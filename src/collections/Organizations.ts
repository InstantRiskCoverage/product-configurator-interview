import type { CollectionConfig } from "payload";
import { catalogEndpoint } from "../endpoints/catalog";
import { generalStatusField, handleField, titleField } from "./common";

export const Organizations: CollectionConfig = {
	slug: "organizations",
	admin: {
		useAsTitle: "title",
	},
	endpoints: [catalogEndpoint("organization")],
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
		},
	],
};
