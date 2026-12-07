import type { CollectionConfig } from "payload";
import { catalogRead, internalOnly } from "@/access/tenancy";
import { assertOptionEmpty } from "./catalogGuards";
import {
	generalStatusField,
	handleField,
	relationId,
	titleField,
} from "./common";

export const ProductOptions: CollectionConfig = {
	slug: "productOptions",
	access: {
		read: catalogRead("product"),
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	admin: {
		useAsTitle: "handle",
	},
	hooks: {
		beforeValidate: [
			async ({ data, originalDoc, operation, req }) => {
				if (
					operation === "update" &&
					data &&
					"product" in data &&
					relationId(data.product) !== relationId(originalDoc?.product)
				) {
					await assertOptionEmpty(req, originalDoc.id, "move");
				}
				return data;
			},
		],
		beforeDelete: [
			({ id, req }) => assertOptionEmpty(req, Number(id), "delete"),
		],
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
