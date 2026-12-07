import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";
import { generalStatusField, handleField, titleField } from "./common";

export const Products: CollectionConfig = {
	slug: "products",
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
		handleField,
		titleField,
		generalStatusField,
		{
			name: "attributes",
			type: "json",
			required: true,
			defaultValue: {},
			validate: (_val) => {
				return true;
			},
		},
		{
			name: "options",
			type: "join",
			collection: "productOptions",
			on: "product",
		},
		{
			name: "skus",
			type: "join",
			collection: "skus",
			on: "product",
		},
		{
			name: "availabilityRules",
			label: "Availability Rules",
			type: "join",
			collection: "availabilityRules",
			on: "product",
		},
	],
};
