//src/collections/Skus.ts
import type { CollectionBeforeDeleteHook, CollectionConfig } from "payload";

// SQLite FKs are `ON DELETE set null` but locationSkus.sku is NOT NULL, so
// dependent bridge rows must be removed first, in the same transaction.
const deleteDependentLocationSkus: CollectionBeforeDeleteHook = async ({
	id,
	req,
}) => {
	if (!id) return;
	await req.payload.delete({
		collection: "locationSkus",
		where: { sku: { equals: id } },
		req,
		overrideAccess: true,
	});
};

export const Skus: CollectionConfig = {
	slug: "skus",
	hooks: {
		beforeDelete: [deleteDependentLocationSkus],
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
