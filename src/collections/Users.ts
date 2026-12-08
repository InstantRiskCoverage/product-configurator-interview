import type { CollectionConfig } from "payload";
import { APIError } from "payload";
import { internalOnly, isInternal } from "@/access/tenancy";
import { readScope, SCOPE_LEVELS, scopeFields } from "./common";

export const Users: CollectionConfig = {
	slug: "users",
	admin: {
		useAsTitle: "email",
		defaultColumns: ["email", "role", "client", "organization", "location"],
	},
	auth: {
		useAPIKey: {
			reveal: true,
		},
		useSessions: true,
	},
	access: {
		admin: ({ req }) => Boolean(req.user),
		create: internalOnly,
		delete: internalOnly,
		read: ({ req }) =>
			isInternal(req.user) ||
			(req.user ? { id: { equals: req.user.id } } : false),
		update: ({ req }) =>
			isInternal(req.user) ||
			(req.user ? { id: { equals: req.user.id } } : false),
	},
	hooks: {
		beforeValidate: [
			async ({ data, originalDoc, operation, req }) => {
				if (!data) return data;

				// The very first user (created from the admin "create first user"
				// screen) is always staff, otherwise nobody could manage the system.
				// Any other new user is a customer unless staff say otherwise.
				if (operation === "create") {
					const { totalDocs } = await req.payload.count({
						collection: "users",
						req,
					});
					if (totalDocs === 0) data.role = "internal";
					else data.role ??= "customer";
				}

				// Only staff (or trusted server code, which has no req.user) may
				// change a user's role or tenant binding.
				if (req.user && !isInternal(req.user)) {
					data.role = originalDoc?.role;
					for (const level of SCOPE_LEVELS) data[level] = originalDoc?.[level];
				}

				// Users created before roles existed have no role. They were all
				// staff, so they become internal the next time they are saved.
				const role =
					("role" in data ? data.role : originalDoc?.role) ?? "internal";
				data.role = role;

				const merged = Object.fromEntries(
					SCOPE_LEVELS.map((level) => [
						level,
						level in data ? data[level] : originalDoc?.[level],
					]),
				);

				if (role === "internal") {
					for (const level of SCOPE_LEVELS) data[level] = null;
					return data;
				}

				let scope: ReturnType<typeof readScope>;
				try {
					scope = readScope(merged);
				} catch (error) {
					throw new APIError((error as Error).message, 400);
				}
				if (!scope) {
					throw new APIError(
						"Customer users must be bound to a client, organization or location.",
						400,
					);
				}
				return data;
			},
		],
	},
	fields: [
		// Email added by default
		{
			// Deliberately no `defaultValue`: it would become a database default
			// and turn existing (staff) users into customers when the column is
			// added. New users default to "customer" in the hook above instead.
			name: "role",
			type: "select",
			options: [
				{ label: "Internal (IRC staff)", value: "internal" },
				{ label: "Customer", value: "customer" },
			],
			admin: {
				description:
					"Internal users manage everything. Customers see and manage only their own part of the tenant tree.",
				// Hidden when nobody is signed in, which is only the "create first
				// user" screen: that user always becomes internal (see the hook).
				condition: (_data, _siblingData, { user }) => Boolean(user),
			},
		},
		...scopeFields({
			description:
				"Customers only: the single client, organization or location this user belongs to.",
			// Also shown while the role is still empty: a new user without a
			// role becomes a customer, so the form must ask for the tenant.
			// Hidden when nobody is signed in, which is only the "create first
			// user" screen: that user always becomes internal, and the pickers
			// cannot load tenants without a signed-in user.
			condition: (data, _siblingData, { user }) =>
				Boolean(user) && data?.role !== "internal",
		}),
	],
};
