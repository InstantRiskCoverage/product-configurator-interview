import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";
import { generalStatusField, handleField, titleField } from "./common";

export const ProductOptionValues: CollectionConfig = {
	slug: "productOptionValues",
	access: {
		read: authenticated,
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	admin: {
		useAsTitle: "title",
	},
	fields: [
		titleField,
		generalStatusField,
		handleField,
		{
			name: "productOption",
			type: "relationship",
			relationTo: "productOptions",
			required: true,
		},
		{
			name: "skus",
			type: "join",
			collection: "skus",
			on: "productOptionValues",
		},
	],
};
