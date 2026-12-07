import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";
import { assertSkuDeletable, assertValidSkuValues } from "./catalogGuards";
import { relationId, relationIds } from "./common";
import { buildSkuLabel } from "./skuLabels";

export const Skus: CollectionConfig = {
	slug: "skus",
	access: {
		read: authenticated,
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
				await assertValidSkuValues(
					req,
					productId,
					relationIds(
						"productOptionValues" in data
							? data.productOptionValues
							: originalDoc?.productOptionValues,
					),
				);
				return data;
			},
		],
		beforeDelete: [({ id, req }) => assertSkuDeletable(req, Number(id))],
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
