import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";
import { assertOptionValueDeletable } from "./catalogGuards";
import {
	generalStatusField,
	handleField,
	relationId,
	titleField,
} from "./common";
import { refreshSkuLabels } from "./skuLabels";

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
	hooks: {
		beforeDelete: [
			({ id, req }) => assertOptionValueDeletable(req, Number(id)),
		],
		afterChange: [
			// SKU labels include value titles, ordered by option
			async ({ doc, previousDoc, operation, req }) => {
				const changed =
					previousDoc?.title !== doc.title ||
					relationId(previousDoc?.productOption) !==
						relationId(doc.productOption);
				if (operation === "update" && changed) {
					await refreshSkuLabels(req, {
						productOptionValues: { in: [doc.id] },
					});
				}
				return doc;
			},
		],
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
