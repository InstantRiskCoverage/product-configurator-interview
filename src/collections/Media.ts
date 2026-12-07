import type { CollectionConfig } from "payload";
import { internalOnly } from "@/access/tenancy";

export const Media: CollectionConfig = {
	slug: "media",
	access: {
		read: () => true,
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
	},
	fields: [
		{
			name: "alt",
			type: "text",
			required: true,
		},
	],
	upload: true,
};
