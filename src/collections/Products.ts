import type { CollectionConfig } from "payload";
import { catalogRead, internalOnly } from "@/access/tenancy";
import { refuseDeleteWhileReferenced } from "./catalogGuards";
import { generalStatusField, handleField, titleField } from "./common";
import { refreshGrantLabelsOnRename } from "./grantLabels";
import { refreshRuleLabelsOnRename } from "./ruleLabels";
import { refreshSkuLabels } from "./skuLabels";

export const Products: CollectionConfig = {
	slug: "products",
	access: {
		read: catalogRead("id"),
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	admin: {
		useAsTitle: "title",
	},
	hooks: {
		beforeDelete: [refuseDeleteWhileReferenced("products", "product")],
		afterChange: [
			// Rule and grant labels include the product title
			refreshRuleLabelsOnRename("product"),
			refreshGrantLabelsOnRename("product"),
			// SKU labels include the product title
			async ({ doc, previousDoc, operation, req }) => {
				if (operation === "update" && previousDoc?.title !== doc.title) {
					await refreshSkuLabels(
						req.payload,
						{ product: { equals: doc.id } },
						req,
					);
				}
				return doc;
			},
		],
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
