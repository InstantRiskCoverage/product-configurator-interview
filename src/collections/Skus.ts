import type { CollectionConfig } from "payload";
import { authenticated, internalOnly } from "@/access/tenancy";
import { relationId, relationIds } from "./common";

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

				const [product, valuesResult] = await Promise.all([
					req.payload
						.findByID({ collection: "products", id: productId, depth: 0, req })
						.catch(() => null),
					valueIds.length > 0
						? req.payload.find({
								collection: "productOptionValues",
								where: { id: { in: valueIds } },
								pagination: false,
								depth: 0,
								req,
							})
						: Promise.resolve({ docs: [] }),
				]);

				const valueTitles = valuesResult.docs
					.map((doc) => doc.title)
					.sort((a, b) => a.localeCompare(b));
				const productTitle = product?.title ?? `Product ${productId}`;
				data.label =
					valueTitles.length > 0
						? `${productTitle} — ${valueTitles.join(" / ")}`
						: productTitle;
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
