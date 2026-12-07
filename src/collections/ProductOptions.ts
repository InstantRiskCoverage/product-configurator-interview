import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";
import { generalStatusField, handleField, titleField } from "./common";

export const ProductOptions: CollectionConfig = {
	slug: "productOptions",
	access: {
		read: authenticated,
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	admin: {
		useAsTitle: "handle",
	},
	fields: [
		handleField,
		titleField,
		generalStatusField,
		{
			name: "product",
			type: "relationship",
			relationTo: "products",
			required: true,
		},
		{
			name: "values",
			type: "join",
			collection: "productOptionValues",
			on: "productOption",
		},
	],
};
