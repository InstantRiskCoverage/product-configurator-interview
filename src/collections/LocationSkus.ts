// src/collections/LocationSkus.ts
import {
	type CollectionBeforeValidateHook,
	type CollectionConfig,
	ValidationError,
} from "payload";
import { generalStatusField } from "./common";

const normalizeRelationshipValue = (val: unknown) =>
	typeof val === "object" && val !== null
		? (val as { id: number | string }).id
		: val;

const preventDuplicateLocationSku: CollectionBeforeValidateHook = async ({
	data,
	originalDoc,
	req,
}) => {
	const locationId = normalizeRelationshipValue(
		data?.location ?? originalDoc?.location,
	);
	const skuId = normalizeRelationshipValue(data?.sku ?? originalDoc?.sku);

	// Missing values are reported by the fields' own `required` validation.
	if (locationId === undefined || locationId === null) return data;
	if (skuId === undefined || skuId === null) return data;

	const locationSkuId = normalizeRelationshipValue(originalDoc?.id);

	const existing = await req.payload.find({
		collection: "locationSkus",
		where: {
			and: [
				{ location: { equals: locationId } },
				{ sku: { equals: skuId } },
				...(locationSkuId !== undefined && locationSkuId !== null
					? [{ id: { not_equals: locationSkuId } }]
					: []),
			],
		},
		depth: 0,
		limit: 1,
		pagination: false,
		req,
	});

	if (existing.docs.length > 0) {
		throw new ValidationError({
			collection: "locationSkus",
			errors: [
				{
					message: "This SKU is already assigned to this location.",
					path: "sku",
				},
			],
			req,
		});
	}

	return data;
};

export const LocationSkus: CollectionConfig = {
	slug: "locationSkus",
	labels: {
		plural: "Location SKUs",
		singular: "Location SKU",
	},
	typescript: {
		interface: "LocationSku",
	},
	admin: {
		group: "Product",
		defaultColumns: ["location", "sku", "status", "updatedAt"],
	},
	// Mirrors Locations.ts / Skus.ts, which define no custom `access`.
	fields: [
		{
			name: "location",
			type: "relationship",
			relationTo: "locations",
			required: true,
		},
		{
			name: "sku",
			type: "relationship",
			relationTo: "skus",
			required: true,
		},
		generalStatusField,
	],
	hooks: {
		beforeValidate: [preventDuplicateLocationSku],
	},
};
