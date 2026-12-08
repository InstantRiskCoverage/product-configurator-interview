import type { CollectionConfig } from "payload";
import { catalogRead, internalOnly } from "@/access/tenancy";
import { assertOptionValueUnused } from "./catalogGuards";
import {
	generalStatusField,
	handleField,
	JOIN_COLUMNS,
	relationId,
	titleField,
} from "./common";
import { refreshSkuLabels } from "./skuLabels";

export const ProductOptionValues: CollectionConfig = {
	slug: "productOptionValues",
	access: {
		read: catalogRead("productOption.product"),
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	admin: {
		useAsTitle: "title",
	},
	hooks: {
		beforeValidate: [
			async ({ data, originalDoc, operation, req }) => {
				if (
					operation === "update" &&
					data &&
					"productOption" in data &&
					relationId(data.productOption) !==
						relationId(originalDoc?.productOption)
				) {
					await assertOptionValueUnused(req, originalDoc.id, "move");
				}
				return data;
			},
		],
		beforeDelete: [
			({ id, req }) => assertOptionValueUnused(req, Number(id), "delete"),
		],
		afterChange: [
			// SKU labels include value titles, ordered by option
			async ({ doc, previousDoc, operation, req }) => {
				const changed =
					previousDoc?.title !== doc.title ||
					relationId(previousDoc?.productOption) !==
						relationId(doc.productOption);
				if (operation === "update" && changed) {
					await refreshSkuLabels(
						req.payload,
						{ productOptionValues: { in: [doc.id] } },
						req,
					);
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
			admin: { defaultColumns: JOIN_COLUMNS.skus },
		},
	],
};
