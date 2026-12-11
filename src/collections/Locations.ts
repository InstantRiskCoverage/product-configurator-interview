// src/collections/Locations.ts

import type { CollectionBeforeDeleteHook, CollectionConfig } from "payload";
import { locationCatalogEndpoint } from "../endpoints/locationCatalog";
import { generalStatusField, titleField } from "./common";

// SQLite FKs are `ON DELETE set null` but locationSkus.location is NOT NULL,
// so dependent bridge rows must be removed first, in the same transaction.
const deleteDependentLocationSkus: CollectionBeforeDeleteHook = async ({
	id,
	req,
}) => {
	if (!id) return;
	await req.payload.delete({
		collection: "locationSkus",
		where: { location: { equals: id } },
		req,
		overrideAccess: true,
	});
};

export const Locations: CollectionConfig = {
	slug: "locations",
	admin: {
		useAsTitle: "title",
	},
	endpoints: [locationCatalogEndpoint],
	hooks: {
		beforeDelete: [deleteDependentLocationSkus],
	},
	fields: [
		titleField,
		generalStatusField,
		{
			name: "organization",
			type: "relationship",
			relationTo: "organizations",
			required: true,
		},
		{
			name: "address",
			label: "Address of Location",
			type: "text",
			required: true,
		},
	],
};
