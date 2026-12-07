import type { CollectionConfig } from "payload";
import { APIError } from "payload";
import { catalogRead, internalOnly } from "@/access/tenancy";
import { assertSkuDeletable, assertValidSkuValues } from "./catalogGuards";
import { isUniqueViolation, relationId, relationIds } from "./common";
import { buildSkuLabel } from "./skuLabels";

export const DUPLICATE_SKU_MESSAGE =
	"A SKU with exactly these option values already exists for this product.";

/** `productId:valueId.valueId…`, value IDs sorted, so order does not matter. */
export const combinationKey = (productId: number, valueIds: number[]): string =>
	`${productId}:${[...valueIds].sort((a, b) => a - b).join(".")}`;

export const Skus: CollectionConfig = {
	slug: "skus",
	access: {
		read: catalogRead("product"),
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	labels: {
		plural: "SKUs",
		singular: "SKU",
	},
	admin: {
		useAsTitle: "label",
		defaultColumns: ["label", "product", "productOptionValues"],
	},
	hooks: {
		beforeValidate: [
			async ({ data, originalDoc, operation, req }) => {
				if (!data) return data;
				// Only check when the SKU's makeup is being set or changed. Label
				// refreshes re-save SKUs with no data and must not be blocked by
				// an older SKU that predates these checks.
				const touched =
					operation === "create" ||
					"product" in data ||
					"productOptionValues" in data;
				if (!touched) return data;

				const productId = relationId(
					"product" in data ? data.product : originalDoc?.product,
				);
				if (productId === null) return data; // `required` reports this
				const valueIds = relationIds(
					"productOptionValues" in data
						? data.productOptionValues
						: originalDoc?.productOptionValues,
				);
				await assertValidSkuValues(req, productId, valueIds);

				// One SKU per combination of values. A unique column backs this
				// up so concurrent writes cannot both succeed.
				data.combinationKey = combinationKey(productId, valueIds);
				const clash = await req.payload.find({
					collection: "skus",
					where: {
						and: [
							{ combinationKey: { equals: data.combinationKey } },
							...(originalDoc?.id
								? [{ id: { not_equals: originalDoc.id } }]
								: []),
						],
					},
					limit: 1,
					depth: 0,
					select: {},
					req,
				});
				if (clash.totalDocs > 0) {
					throw new APIError(
						`${DUPLICATE_SKU_MESSAGE} (SKU ${clash.docs[0].id})`,
						409,
					);
				}
				return data;
			},
		],
		beforeDelete: [({ id, req }) => assertSkuDeletable(req, Number(id))],
		afterError: [
			({ error }) =>
				isUniqueViolation(error, "combinationKey")
					? {
							status: 409,
							response: { errors: [{ message: DUPLICATE_SKU_MESSAGE }] },
						}
					: undefined,
		],
		beforeChange: [
			async ({ data, originalDoc, req }) => {
				if (!data) return data;
				const productId = relationId(
					"product" in data ? data.product : originalDoc?.product,
				);
				if (productId === null) return data;

				const valueIds = relationIds(
					"productOptionValues" in data
						? data.productOptionValues
						: originalDoc?.productOptionValues,
				);

				data.label = await buildSkuLabel(req, productId, valueIds);
				return data;
			},
		],
	},
	fields: [
		{
			name: "combinationKey",
			type: "text",
			unique: true,
			index: true,
			admin: { hidden: true },
		},
		{
			name: "label",
			type: "text",
			admin: {
				readOnly: true,
				description:
					"Auto-generated display label from product and option values (used in Admin pickers).",
			},
		},
		{
			name: "product",
			type: "relationship",
			relationTo: "products",
			hasMany: false,
			required: true,
		},
		{
			name: "productOptionValues",
			type: "relationship",
			relationTo: "productOptionValues",
			hasMany: true,
		},
	],
};
