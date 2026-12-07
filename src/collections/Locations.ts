import type { CollectionConfig } from "payload";
import { internalOnly, tenantRead } from "@/access/tenancy";
import { generalStatusField, titleField } from "./common";

export const Locations: CollectionConfig = {
	slug: "locations",
	access: {
		read: tenantRead("locations"),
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
		{
			name: "availabilityRules",
			label: "Availability Rules",
			type: "join",
			collection: "availabilityRules",
			on: "location",
		},
	],
};
