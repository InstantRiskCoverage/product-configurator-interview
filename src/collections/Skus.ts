import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";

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
	fields: [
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
