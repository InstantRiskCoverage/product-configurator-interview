import type { CollectionConfig, Where } from "payload";
import { APIError } from "payload";
import {
	authenticated,
	getCustomerTenancy,
	getEntitledProducts,
	internalOnly,
	isCustomer,
	isInternal,
	isScopeManageable,
	scopeWhere,
} from "@/access/tenancy";
import {
	generalStatusField,
	isUniqueViolation,
	readScope,
	relationId,
	relationIds,
	SCOPE_LEVELS,
	type ScopeRef,
	scopeFields,
} from "./common";
import { buildRuleLabel } from "./ruleLabels";

/**
 * An availability rule connects one tenant (client, organization or location)
 * to one product and narrows which of the product's SKUs can be sold there.
 *
 * How rules combine (see src/availability/resolve.ts):
 * - A product is only available under a client that has an active *internal*
 *   client-level `allowAll` rule for it: the grant (opt-in entitlement).
 *   Narrowing rules never grant, so writing a restriction cannot start sales.
 * - Every active rule on the location's client, organization and location is
 *   applied, and a SKU must pass all of them. Rules can only remove SKUs, so a
 *   lower tier or a customer can never widen what IRC allowed.
 */
export const RULE_MODES = [
	"allowAll",
	"allowOnly",
	"exclude",
	"block",
] as const;
export type RuleMode = (typeof RULE_MODES)[number];

const SELECTION_MODES: ReadonlySet<string> = new Set(["allowOnly", "exclude"]);

const usesSelection = (data: { mode?: string } | undefined) =>
	SELECTION_MODES.has(data?.mode ?? "");

export const DUPLICATE_RULE_MESSAGE =
	"An active rule with the same tenant, product, source and mode already exists. Edit or archive it instead.";

/** True for the database's unique-constraint error on `uniqueKey`. */
export const isDuplicateRuleError = (error: unknown): boolean =>
	isUniqueViolation(error, "uniqueKey");

const filterByProduct =
	(path: string) =>
	({ data }: { data: { product?: unknown } }) => {
		const productId = relationId(data?.product);
		return productId === null ? true : { [path]: { equals: productId } };
	};

export const AvailabilityRules: CollectionConfig = {
	slug: "availabilityRules",
	labels: { singular: "Availability Rule", plural: "Availability Rules" },
	admin: {
		useAsTitle: "label",
		defaultColumns: ["label", "source", "mode", "status", "updatedAt"],
		description:
			"Connects clients, organizations and locations to products. Rules only ever narrow what is available.",
	},
	versions: { maxPerDoc: 50 },
	access: {
		read: async ({ req }) => {
			if (!req.user) return false;
			if (isInternal(req.user)) return true;
			const tenancy = await getCustomerTenancy(req);
			const inScope = tenancy ? scopeWhere(tenancy.readable) : false;
			return customerRulesWhere(req, inScope);
		},
		// Customers may create; the beforeValidate hook checks what they create.
		create: authenticated,
		update: async ({ req }) => customerManagedRules(req),
		delete: async ({ req }) => customerManagedRules(req),
		// Payload checks history separately from `read` and defaults to "any
		// signed-in user". Old versions include internal rules and their notes.
		readVersions: internalOnly,
	},
	hooks: {
		beforeValidate: [
			async ({ data, originalDoc, req }) => {
				if (!data) return data;
				const value = (key: string): unknown =>
					key in data ? data[key] : originalDoc?.[key];

				// 1. Exactly one scope
				let scope: ScopeRef | null;
				try {
					scope = readScope(
						Object.fromEntries(SCOPE_LEVELS.map((l) => [l, value(l)])),
					);
				} catch (error) {
					throw new APIError((error as Error).message, 400);
				}
				if (!scope) {
					throw new APIError(
						"A rule needs a client, organization or location.",
						400,
					);
				}

				// 2. Customers only write their own rules, inside their own tenants
				if (isCustomer(req.user)) {
					data.source = "customer";
					const tenancy = await getCustomerTenancy(req);
					if (!tenancy || !isScopeManageable(tenancy, scope)) {
						throw new APIError(
							"You can only manage rules for your own client, organization or location.",
							403,
						);
					}
				}

				const productId = relationId(value("product"));
				if (productId === null) return data; // `required` reports this

				// Customers only write rules for products their client is
				// entitled to. Otherwise the rule's label would reveal a product
				// they cannot see. Checked when the product is set or changed.
				if (
					isCustomer(req.user) &&
					productId !== relationId(originalDoc?.product) &&
					!(await getEntitledProducts(req)).includes(productId)
				) {
					throw new APIError(
						"You can only manage rules for products your client is entitled to.",
						403,
					);
				}

				// 3. Selections must belong to the product, and only make sense
				//    for allowOnly / exclude
				const mode = (value("mode") ?? "allowAll") as RuleMode;

				// allowAll removes nothing, so its only meaning is the grant. Refuse
				// it anywhere else, so every allowAll row is a grant and nobody
				// writes one expecting it to do something.
				if (
					mode === "allowAll" &&
					(scope.level !== "client" ||
						(value("source") ?? "internal") !== "internal")
				) {
					throw new APIError(
						'"allowAll" is the grant that entitles a client to a product, so only internal client-level rules can use it. Below the client, or for customer rules, use allowOnly, exclude or block, or add no rule.',
						400,
					);
				}

				if (!SELECTION_MODES.has(mode)) {
					data.optionValues = [];
					data.skus = [];
				} else {
					const optionValueIds = relationIds(value("optionValues"));
					const skuIds = relationIds(value("skus"));
					if (optionValueIds.length === 0 && skuIds.length === 0) {
						throw new APIError(
							`Mode "${mode}" needs at least one option value or SKU. Use "block" to stop the product, or remove the rule to stop narrowing.`,
							400,
						);
					}
					await assertBelongsToProduct(req, productId, optionValueIds, skuIds);
				}

				// 4. One active rule per (scope, product, source, mode), enforced by
				//    a unique column so concurrent writes cannot both succeed. Rules
				//    of different modes combine cleanly, so the same author may keep
				//    e.g. an allowOnly and an exclude side by side.
				const source = (value("source") ?? "internal") as string;
				const status = (value("status") ?? "active") as string;
				data.uniqueKey =
					status === "active"
						? `${scope.level}:${scope.id}|product:${productId}|${source}|${mode}`
						: null;

				if (data.uniqueKey) {
					const clash = await req.payload.find({
						collection: "availabilityRules",
						where: {
							and: [
								{ uniqueKey: { equals: data.uniqueKey } },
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
							`${DUPLICATE_RULE_MESSAGE} (rule ${clash.docs[0].id})`,
							409,
						);
					}
				}

				return data;
			},
		],
		// If two writes race past the check above, the unique column rejects the
		// second one with a generic "Value must be unique" validation error.
		// Report it over the REST API as the same 409 the check returns.
		afterError: [
			({ error }) =>
				isDuplicateRuleError(error)
					? {
							status: 409,
							response: { errors: [{ message: DUPLICATE_RULE_MESSAGE }] },
						}
					: undefined,
		],
		beforeChange: [
			async ({ data, originalDoc, req }) => {
				const label = await buildRuleLabel(req, { ...originalDoc, ...data });
				if (label !== null) data.label = label;
				return data;
			},
		],
	},
	fields: [
		{
			name: "label",
			type: "text",
			admin: { readOnly: true },
		},
		...scopeFields({
			description: "Set exactly one: the tenant this rule applies to.",
		}),
		{
			type: "row",
			fields: [
				{
					name: "product",
					type: "relationship",
					relationTo: "products",
					required: true,
					index: true,
					admin: { width: "50%" },
				},
				{
					name: "source",
					type: "select",
					required: true,
					defaultValue: "internal",
					index: true,
					options: [
						{ label: "Internal (IRC underwriting / ops)", value: "internal" },
						{ label: "Customer (client preference)", value: "customer" },
					],
					admin: {
						width: "25%",
						description: "Forced to Customer for customer users.",
					},
				},
				{ ...generalStatusField, admin: { width: "25%" } },
			],
		},
		{
			name: "mode",
			type: "select",
			required: true,
			defaultValue: "allowAll",
			options: [
				{
					label: "Grant the product (client, internal only)",
					value: "allowAll",
				},
				{ label: "Allow only the selected values / SKUs", value: "allowOnly" },
				{ label: "Exclude the selected values / SKUs", value: "exclude" },
				{ label: "Block the product", value: "block" },
			],
			admin: {
				description:
					"An internal client-level Grant is what makes a product available to a client at all. The other modes only narrow it.",
			},
		},
		{
			name: "optionValues",
			type: "relationship",
			relationTo: "productOptionValues",
			hasMany: true,
			filterOptions: filterByProduct("productOption.product"),
			admin: {
				condition: usesSelection,
				description:
					"Allow only: for each option you pick values for, a SKU must use one of them (other options are untouched). Exclude: SKUs using any of these values are removed.",
			},
		},
		{
			name: "skus",
			label: "SKUs",
			type: "relationship",
			relationTo: "skus",
			hasMany: true,
			filterOptions: filterByProduct("product"),
			admin: {
				condition: usesSelection,
				description:
					"Allow only: SKUs must be in this list. Exclude: these SKUs are removed.",
			},
		},
		{
			name: "reason",
			type: "textarea",
			admin: {
				description:
					"Why this rule exists. Shown to internal users only (explain mode), never to end users.",
			},
		},
		{
			name: "uniqueKey",
			type: "text",
			unique: true,
			index: true,
			admin: { hidden: true },
		},
	],
};

async function customerManagedRules(
	req: Parameters<typeof getCustomerTenancy>[0],
): Promise<boolean | Where> {
	if (!req.user) return false;
	if (isInternal(req.user)) return true;
	const tenancy = await getCustomerTenancy(req);
	const inScope = tenancy ? scopeWhere(tenancy.manageable) : false;
	return customerRulesWhere(req, inScope);
}

/**
 * Customer rules in the given scope, limited to products the customer's client
 * is still entitled to. When the entitlement is revoked or the client is
 * blocked, the product disappears for the customer, and so do their rules
 * for it.
 */
async function customerRulesWhere(
	req: Parameters<typeof getCustomerTenancy>[0],
	inScope: Where | false,
): Promise<Where | false> {
	if (!inScope) return false;
	const products = await getEntitledProducts(req);
	if (products.length === 0) return false;
	return {
		and: [
			{ source: { equals: "customer" } },
			{ product: { in: products } },
			inScope,
		],
	};
}

async function assertBelongsToProduct(
	req: Parameters<typeof getCustomerTenancy>[0],
	productId: number,
	optionValueIds: number[],
	skuIds: number[],
): Promise<void> {
	if (optionValueIds.length > 0) {
		const { docs } = await req.payload.find({
			collection: "productOptionValues",
			where: { id: { in: optionValueIds } },
			pagination: false,
			depth: 1,
			req,
		});
		const foreign = optionValueIds.filter((id) => {
			const doc = docs.find((d) => d.id === id);
			const option =
				doc && typeof doc.productOption === "object" ? doc.productOption : null;
			return !option || relationId(option.product) !== productId;
		});
		if (foreign.length > 0) {
			throw new APIError(
				`Option values ${foreign.join(", ")} do not belong to this product.`,
				400,
			);
		}
	}
	if (skuIds.length > 0) {
		const { docs } = await req.payload.find({
			collection: "skus",
			where: { id: { in: skuIds } },
			pagination: false,
			depth: 0,
			req,
		});
		const foreign = skuIds.filter((id) => {
			const doc = docs.find((d) => d.id === id);
			return !doc || relationId(doc.product) !== productId;
		});
		if (foreign.length > 0) {
			throw new APIError(
				`SKUs ${foreign.join(", ")} do not belong to this product.`,
				400,
			);
		}
	}
}
