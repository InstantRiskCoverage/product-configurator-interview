import type { CollectionConfig, Where } from "payload";
import { APIError } from "payload";
import { internalOnly } from "@/access/tenancy";
import { generalStatusField, isUniqueViolation, relationId } from "./common";
import { buildGrantLabel } from "./grantLabels";

export const DUPLICATE_GRANT_MESSAGE =
	"This client already has a catalog grant for this product. Activate, archive or edit that grant instead.";

/**
 * True for the database's unique-constraint error on `(client, product)`.
 * SQLite reports a compound index violation against one of its columns.
 */
export const isDuplicateGrantError = (error: unknown): boolean =>
	isUniqueViolation(error, "client_id") ||
	isUniqueViolation(error, "product_id");

export const CatalogGrants: CollectionConfig = {
	slug: "catalogGrants",
	admin: {
		useAsTitle: "label",
		defaultColumns: ["label", "status", "updatedAt"],
		description:
			"Activate a grant when this client's contract permits selling the product. Availability rules narrow the variants it can sell.",
	},
	access: {
		read: internalOnly,
		create: internalOnly,
		update: internalOnly,
		delete: internalOnly,
		readVersions: internalOnly,
	},
	versions: { maxPerDoc: 50 },
	indexes: [{ fields: ["client", "product"], unique: true }],
	hooks: {
		beforeChange: [
			async ({ data, originalDoc, req }) => {
				const grant = { ...originalDoc, ...data };

				// One grant per client and product. The unique index backs this;
				// checking first gives a clear 409 instead of the database's
				// "client_id must be unique".
				const clientId = relationId(grant.client);
				const productId = relationId(grant.product);
				if (clientId !== null && productId !== null) {
					const clash = await req.payload.find({
						collection: "catalogGrants",
						where: {
							and: [
								{ client: { equals: clientId } },
								{ product: { equals: productId } },
								...(originalDoc?.id
									? [{ id: { not_equals: originalDoc.id } } satisfies Where]
									: []),
							],
						},
						limit: 1,
						depth: 0,
						select: {},
						req,
					});
					if (clash.totalDocs > 0) {
						throw new APIError(
							`${DUPLICATE_GRANT_MESSAGE} (grant ${clash.docs[0].id})`,
							409,
						);
					}
				}

				const label = await buildGrantLabel(req, grant);
				if (label !== null) data.label = label;
				return data;
			},
		],
		// If two writes race past the check above, the unique index rejects the
		// second one. Report it over the REST API as the same 409.
		afterError: [
			({ error }) =>
				isDuplicateGrantError(error)
					? {
							status: 409,
							response: { errors: [{ message: DUPLICATE_GRANT_MESSAGE }] },
						}
					: undefined,
		],
	},
	fields: [
		{
			name: "label",
			type: "text",
			admin: { readOnly: true },
		},
		{
			name: "client",
			type: "relationship",
			relationTo: "clients",
			required: true,
			index: true,
		},
		{
			name: "product",
			type: "relationship",
			relationTo: "products",
			required: true,
			index: true,
		},
		{ ...generalStatusField, defaultValue: "draft" },
	],
};
