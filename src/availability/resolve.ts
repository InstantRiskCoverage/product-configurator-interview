/**
 * Pure availability resolution: no Payload or database imports, so it can be
 * unit tested directly and reused by any caller (REST, checkout, jobs).
 *
 * Model:
 * 1. A product is only sold under a client that has an active *internal*
 *    client-level `allowAll` rule for it (the grant, an opt-in entitlement),
 *    and only while the client, organization, location and product are all
 *    active. Restricting rules never grant, so writing a restriction can
 *    never start sales.
 * 2. Every active rule on the location's client, organization and location
 *    (internal and customer) applies, and a SKU must pass all of them. Rules
 *    can only remove SKUs, so evaluation order does not matter and nothing
 *    below can widen what is allowed above.
 * 3. Options and option values are derived from the surviving SKUs, so the
 *    configurator never offers a value that leads to no SKU.
 */

export type EntityStatus = "draft" | "active" | "archived";
export type ScopeLevel = "client" | "organization" | "location";
export type RuleSource = "internal" | "customer";
export type RuleMode = "allowAll" | "allowOnly" | "exclude" | "block";

export interface TenantNode {
	id: number;
	title: string;
	status: EntityStatus;
}

export interface Tenant {
	client: TenantNode;
	organization: TenantNode;
	location: TenantNode;
}

export interface CatalogValue {
	id: number;
	handle: string;
	title: string;
	status: EntityStatus;
}

export interface CatalogOption {
	id: number;
	handle: string;
	title: string;
	status: EntityStatus;
	values: CatalogValue[];
}

export interface CatalogSku {
	id: number;
	optionValueIds: number[];
}

export interface CatalogProduct {
	id: number;
	handle: string;
	title: string;
	status: EntityStatus;
	attributes: unknown;
	options: CatalogOption[];
	skus: CatalogSku[];
}

export interface Rule {
	id: number;
	level: ScopeLevel;
	scopeId: number;
	productId: number;
	source: RuleSource;
	status: EntityStatus;
	mode: RuleMode;
	optionValueIds: number[];
	skuIds: number[];
	reason: string | null;
}

export type ExclusionCode =
	| "TENANT_INACTIVE"
	| "PRODUCT_INACTIVE"
	| "NOT_ENTITLED"
	| "BLOCKED"
	| "CATALOG_INACTIVE"
	| "SKU_MALFORMED"
	| "VALUE_NOT_ALLOWED"
	| "SKU_NOT_ALLOWED"
	| "VALUE_EXCLUDED"
	| "SKU_EXCLUDED";

export interface Exclusion {
	code: ExclusionCode;
	message: string;
	ruleId?: number;
	source?: RuleSource;
	level?: ScopeLevel;
	reason?: string | null;
}

export interface ResolvedValue {
	id: number;
	handle: string;
	title: string;
}

export interface ResolvedOption {
	id: number;
	handle: string;
	title: string;
	/** Only one value is left, so the customer has nothing to choose. */
	locked: boolean;
	/** The value to preselect: the only one left when locked, otherwise null. */
	defaultValueId: number | null;
	values: ResolvedValue[];
}

export interface ResolvedSku {
	id: number;
	optionValueIds: number[];
	/** Option handle → value handle, e.g. `{ "moose-tshirt-size": "moose-tshirt-size-m" }`. */
	selection: Record<string, string>;
}

export interface Resolution {
	available: boolean;
	options: ResolvedOption[];
	skus: ResolvedSku[];
	/** Why the whole product is unavailable (empty when it is available). */
	productExclusions: Exclusion[];
	/** Why each removed SKU was removed. */
	excludedSkus: Array<{ id: number; exclusions: Exclusion[] }>;
}

const LEVELS: ScopeLevel[] = ["client", "organization", "location"];

/**
 * The grant that entitles a client to a product: an internal, client-level
 * `allowAll` rule. Shared by the resolver, the product list and catalog read
 * access, so all three agree on what "entitled" means.
 */
export const isGrant = (
	rule: Pick<Rule, "level" | "source" | "mode">,
): boolean =>
	rule.level === "client" &&
	rule.source === "internal" &&
	rule.mode === "allowAll";

/** Rules that apply to this tenant chain and product. */
export const applicableRules = <R extends Rule>(
	tenant: Tenant,
	productId: number,
	rules: R[],
): R[] =>
	rules.filter(
		(rule) =>
			rule.status === "active" &&
			rule.productId === productId &&
			tenant[rule.level].id === rule.scopeId,
	);

export function resolveAvailability(
	tenant: Tenant,
	product: CatalogProduct,
	allRules: Rule[],
): Resolution {
	const rules = applicableRules(tenant, product.id, allRules);
	const productExclusions = productLevelExclusions(tenant, product, rules);

	if (productExclusions.length > 0) {
		return {
			available: false,
			options: [],
			skus: [],
			productExclusions,
			excludedSkus: product.skus.map((sku) => ({
				id: sku.id,
				exclusions: productExclusions,
			})),
		};
	}

	const optionByValueId = new Map<number, CatalogOption>();
	const valueById = new Map<number, CatalogValue>();
	for (const option of product.options) {
		for (const value of option.values) {
			optionByValueId.set(value.id, option);
			valueById.set(value.id, value);
		}
	}

	const filters = rules
		.filter((rule) => rule.mode === "allowOnly" || rule.mode === "exclude")
		.map((rule) => compileRule(rule, optionByValueId, valueById));

	const skus: ResolvedSku[] = [];
	const excludedSkus: Resolution["excludedSkus"] = [];
	const survivingValueIds = new Set<number>();

	for (const sku of product.skus) {
		const exclusions = catalogExclusions(
			sku,
			product.options,
			optionByValueId,
			valueById,
		);
		for (const filter of filters) exclusions.push(...filter(sku));

		if (exclusions.length > 0) {
			excludedSkus.push({ id: sku.id, exclusions });
			continue;
		}

		const selection: Record<string, string> = {};
		for (const valueId of sku.optionValueIds) {
			survivingValueIds.add(valueId);
			const option = optionByValueId.get(valueId);
			const value = valueById.get(valueId);
			if (option && value) selection[option.handle] = value.handle;
		}
		skus.push({
			id: sku.id,
			optionValueIds: [...sku.optionValueIds],
			selection,
		});
	}

	const options: ResolvedOption[] = product.options.flatMap((option) => {
		const values = option.values
			.filter((value) => survivingValueIds.has(value.id))
			.map(({ id, handle, title }) => ({ id, handle, title }));
		if (values.length === 0) return [];
		const locked = values.length === 1;
		return [
			{
				id: option.id,
				handle: option.handle,
				title: option.title,
				locked,
				defaultValueId: locked ? values[0].id : null,
				values,
			},
		];
	});

	return {
		available: skus.length > 0,
		options,
		skus,
		productExclusions: [],
		excludedSkus,
	};
}

function productLevelExclusions(
	tenant: Tenant,
	product: CatalogProduct,
	rules: Rule[],
): Exclusion[] {
	const exclusions: Exclusion[] = [];

	for (const level of LEVELS) {
		const node = tenant[level];
		if (node.status !== "active") {
			exclusions.push({
				code: "TENANT_INACTIVE",
				level,
				message: `The ${level} "${node.title}" is ${node.status}.`,
			});
		}
	}

	if (product.status !== "active") {
		exclusions.push({
			code: "PRODUCT_INACTIVE",
			message: `The product "${product.title}" is ${product.status}.`,
		});
	}

	if (!rules.some(isGrant)) {
		exclusions.push({
			code: "NOT_ENTITLED",
			level: "client",
			message: `The client "${tenant.client.title}" has no internal grant for "${product.title}".`,
		});
	}

	for (const rule of rules) {
		if (rule.mode === "block") {
			exclusions.push({
				...ruleRef(rule),
				code: "BLOCKED",
				message: `Blocked at the ${rule.level} "${tenant[rule.level].title}".`,
			});
		}
	}

	return exclusions;
}

function catalogExclusions(
	sku: CatalogSku,
	options: CatalogOption[],
	optionByValueId: Map<number, CatalogOption>,
	valueById: Map<number, CatalogValue>,
): Exclusion[] {
	const exclusions: Exclusion[] = [];

	// A SKU is one value for each of the product's options. Anything else
	// (two colours, or no colour) cannot be sold or shown correctly.
	const valuesPerOption = new Map<number, number>();
	for (const valueId of sku.optionValueIds) {
		const option = optionByValueId.get(valueId);
		if (option) {
			valuesPerOption.set(option.id, (valuesPerOption.get(option.id) ?? 0) + 1);
		}
	}
	for (const option of options) {
		const count = valuesPerOption.get(option.id) ?? 0;
		if (count > 1) {
			exclusions.push({
				code: "SKU_MALFORMED",
				message: `This SKU has more than one value for "${option.title}".`,
			});
		} else if (count === 0 && option.status === "active") {
			exclusions.push({
				code: "SKU_MALFORMED",
				message: `This SKU has no value for "${option.title}".`,
			});
		}
	}

	for (const valueId of sku.optionValueIds) {
		const value = valueById.get(valueId);
		const option = optionByValueId.get(valueId);
		if (!value || !option) {
			exclusions.push({
				code: "CATALOG_INACTIVE",
				message: `Option value ${valueId} is not part of this product.`,
			});
		} else if (option.status !== "active" || value.status !== "active") {
			exclusions.push({
				code: "CATALOG_INACTIVE",
				message: `"${option.title}: ${value.title}" is not active.`,
			});
		}
	}
	return exclusions;
}

const ruleRef = (rule: Rule) => ({
	ruleId: rule.id,
	source: rule.source,
	level: rule.level,
	reason: rule.reason,
});

/** Turns an allowOnly / exclude rule into a function returning a SKU's exclusions. */
function compileRule(
	rule: Rule,
	optionByValueId: Map<number, CatalogOption>,
	valueById: Map<number, CatalogValue>,
): (sku: CatalogSku) => Exclusion[] {
	const ref = ruleRef(rule);
	const skuIds = new Set(rule.skuIds);
	const valueIds = new Set(rule.optionValueIds);
	const describe = (valueId: number) => {
		const option = optionByValueId.get(valueId);
		const value = valueById.get(valueId);
		return option && value ? `${option.title}: ${value.title}` : `${valueId}`;
	};

	if (rule.mode === "exclude") {
		return (sku) => {
			const exclusions: Exclusion[] = [];
			for (const valueId of sku.optionValueIds) {
				if (valueIds.has(valueId)) {
					exclusions.push({
						...ref,
						code: "VALUE_EXCLUDED",
						message: `"${describe(valueId)}" is excluded.`,
					});
				}
			}
			if (skuIds.has(sku.id)) {
				exclusions.push({
					...ref,
					code: "SKU_EXCLUDED",
					message: "This SKU is excluded.",
				});
			}
			return exclusions;
		};
	}

	// allowOnly: for each option the rule picks values for, the SKU's value for
	// that option must be one of them. Options the rule does not mention are
	// left alone, so "Size: M or L" does not also restrict Colour.
	const allowedByOption = new Map<CatalogOption, Set<number>>();
	let unresolved = false;
	for (const valueId of rule.optionValueIds) {
		const option = optionByValueId.get(valueId);
		if (!option) {
			unresolved = true;
			continue;
		}
		const allowed = allowedByOption.get(option) ?? new Set<number>();
		allowed.add(valueId);
		allowedByOption.set(option, allowed);
	}

	// An allowlist must never widen because the catalog changed under it. If
	// any listed value no longer belongs to this product (moved or removed),
	// dropping it would drop that option's restriction ("Black and Small"
	// would become "Black, any size"). And an allowlist with nothing left
	// would allow everything. In both cases the rule allows nothing until staff
	// fix it.
	if (unresolved || (allowedByOption.size === 0 && skuIds.size === 0)) {
		return () => [
			{
				...ref,
				code: "VALUE_NOT_ALLOWED",
				message:
					"This allow-only rule lists values that are no longer part of this product, or nothing at all, so it allows nothing until it is fixed.",
			},
		];
	}

	return (sku) => {
		const exclusions: Exclusion[] = [];
		for (const [option, allowed] of allowedByOption) {
			const valueId = sku.optionValueIds.find(
				(id) => optionByValueId.get(id) === option,
			);
			if (valueId === undefined || !allowed.has(valueId)) {
				exclusions.push({
					...ref,
					code: "VALUE_NOT_ALLOWED",
					message: `Only ${[...allowed].map(describe).join(", ")} allowed for ${option.title}.`,
				});
			}
		}
		if (skuIds.size > 0 && !skuIds.has(sku.id)) {
			exclusions.push({
				...ref,
				code: "SKU_NOT_ALLOWED",
				message: "This SKU is not in the allowed list.",
			});
		}
		return exclusions;
	};
}
