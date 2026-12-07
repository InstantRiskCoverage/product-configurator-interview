import type { CollectionConfig } from "payload";
import { internalOnly, tenantRead } from "@/access/tenancy";
import { refuseDeleteWhileReferenced } from "./catalogGuards";
import { generalStatusField, handleField, titleField } from "./common";
import { refreshRuleLabelsOnRename } from "./ruleLabels";

export const Clients: CollectionConfig = {
	slug: "clients",
	access: {
		read: tenantRead("clients"),
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	admin: {
		useAsTitle: "title",
	},
	hooks: {
		beforeDelete: [refuseDeleteWhileReferenced("clients", "client")],
		// Rule labels include the tenant's title
		afterChange: [refreshRuleLabelsOnRename("client")],
	},
	fields: [
		titleField,
		handleField,
		generalStatusField,
		{
			name: "legal_name",
			label: "Legal Name of Client",
			type: "text",
			required: true,
		},
		{
			name: "legal_address",
			label: "Legal Address of Client",
			type: "text",
			required: true,
		},
		{
			name: "organizations",
			label: "Organizations",
			type: "join",
			collection: "organizations",
			on: "client",
		},
		{
			name: "availabilityRules",
			label: "Availability Rules",
			type: "join",
			collection: "availabilityRules",
			on: "client",
		},
	],
};
