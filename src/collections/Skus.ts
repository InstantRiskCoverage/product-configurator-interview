import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";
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
