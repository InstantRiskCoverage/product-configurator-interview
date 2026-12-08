import type { CollectionConfig } from "payload";
import { internalOnly, tenantRead } from "@/access/tenancy";
import { refuseDeleteWhileReferenced } from "./catalogGuards";
import {
	generalStatusField,
	handleField,
	JOIN_COLUMNS,
	titleField,
} from "./common";
import { refreshRuleLabelsOnRename } from "./ruleLabels";

export const Organizations: CollectionConfig = {
	slug: "organizations",
	access: {
		read: tenantRead("organizations"),
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	admin: {
		useAsTitle: "title",
	},
	hooks: {
		beforeDelete: [
			refuseDeleteWhileReferenced("organizations", "organization"),
		],
		// Rule labels include the tenant's title
		afterChange: [refreshRuleLabelsOnRename("organization")],
	},
	fields: [
		generalStatusField,
		handleField,
		titleField,
		{
			name: "client",
			label: "Client of Organization",
			type: "relationship",
			relationTo: "clients",
			required: true,
		},
		{
			name: "locations",
			type: "join",
			collection: "locations",
			on: "organization",
			admin: { defaultColumns: JOIN_COLUMNS.locations },
		},
		{
			name: "availabilityRules",
			label: "Availability Rules",
			type: "join",
			collection: "availabilityRules",
			on: "organization",
		},
	],
};
