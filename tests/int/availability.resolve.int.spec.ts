import { describe, expect, it } from "vitest";
import {
	type CatalogProduct,
	type Rule,
	resolveAvailability,
	type Tenant,
} from "@/availability/resolve";

// Pure resolver tests: no database involved.

const tenant: Tenant = {
	client: { id: 1, title: "Client", status: "active" },
	organization: { id: 10, title: "Org", status: "active" },
	location: { id: 100, title: "Location", status: "active" },
};

// Size S/M/L (1-3) × Colour Black/Red (11-12) = 6 SKUs, ids 1000 + size*10 + colour
const SIZE = { S: 1, M: 2, L: 3 } as const;
const COLOUR = { BLACK: 11, RED: 12 } as const;

const product: CatalogProduct = {
	id: 7,
	handle: "tee",
	title: "Tee",
	status: "active",
	attributes: {},
	options: [
		{
			id: 70,
			handle: "size",
			title: "Size",
			status: "active",
			values: [
				{ id: SIZE.S, handle: "s", title: "S", status: "active" },
				{ id: SIZE.M, handle: "m", title: "M", status: "active" },
				{ id: SIZE.L, handle: "l", title: "L", status: "active" },
			],
		},
		{
			id: 71,
			handle: "colour",
			title: "Colour",
			status: "active",
			values: [
				{ id: COLOUR.BLACK, handle: "black", title: "Black", status: "active" },
				{ id: COLOUR.RED, handle: "red", title: "Red", status: "active" },
			],
		},
	],
	skus: Object.values(SIZE).flatMap((size) =>
		Object.values(COLOUR).map((colour) => ({
			id: 1000 + size * 10 + colour,
			optionValueIds: [size, colour],
		})),
	),
};

const skuId = (size: number, colour: number) => 1000 + size * 10 + colour;

let nextId = 1;
const rule = (overrides: Partial<Rule>): Rule => ({
	id: nextId++,
	level: "client",
	scopeId: tenant.client.id,
	productId: product.id,
	source: "internal",
	status: "active",
	mode: "exclude",
	optionValueIds: [],
	skuIds: [],
	reason: null,
	...overrides,
});

const at = {
	organization: { level: "organization", scopeId: tenant.organization.id },
	location: { level: "location", scopeId: tenant.location.id },
} as const;

const grant = { clientId: tenant.client.id, productId: product.id };

describe("resolveAvailability", () => {
	it("hides a product the client is not entitled to", () => {
		const result = resolveAvailability(tenant, product, null, []);
		expect(result.available).toBe(false);
		expect(result.productExclusions.map((e) => e.code)).toEqual([
			"NOT_ENTITLED",
		]);
	});

	it("a client block alone is not an entitlement, and explain says both", () => {
		const result = resolveAvailability(tenant, product, null, [
			rule({ mode: "block" }),
		]);
		expect(result.available).toBe(false);
		expect(result.productExclusions.map((e) => e.code)).toEqual([
			"NOT_ENTITLED",
			"BLOCKED",
		]);
	});

	it("a restricting client rule is not an entitlement", () => {
		// Staff narrowing a client that is not contracted yet must not start
		// sales of everything the restriction leaves
		for (const mode of ["allowOnly", "exclude"] as const) {
			const result = resolveAvailability(tenant, product, null, [
				rule({ mode, optionValueIds: [COLOUR.BLACK] }),
			]);
			expect(result.available).toBe(false);
			expect(result.productExclusions.map((e) => e.code)).toEqual([
				"NOT_ENTITLED",
			]);
		}
	});

	it("a grant for another client or product does not entitle", () => {
		for (const other of [
			{ ...grant, clientId: 999 },
			{ ...grant, productId: 999 },
		]) {
			const result = resolveAvailability(tenant, product, other, []);
			expect(result.available).toBe(false);
			expect(result.productExclusions.map((e) => e.code)).toEqual([
				"NOT_ENTITLED",
			]);
		}
	});

	it("does not treat a customer client rule as entitlement", () => {
		const result = resolveAvailability(tenant, product, null, [
			rule({ source: "customer" }),
		]);
		expect(result.available).toBe(false);
	});

	it("offers every SKU and option once entitled", () => {
		const result = resolveAvailability(tenant, product, grant, []);
		expect(result.available).toBe(true);
		expect(result.skus).toHaveLength(6);
		expect(result.options.map((o) => o.values.length)).toEqual([3, 2]);
		expect(result.skus[0].selection).toEqual({ size: "s", colour: "black" });
	});

	it("allowOnly restricts only the options it mentions", () => {
		const result = resolveAvailability(tenant, product, grant, [
			rule({
				...at.organization,
				mode: "allowOnly",
				optionValueIds: [SIZE.M, SIZE.L],
			}),
		]);
		expect(result.skus).toHaveLength(4); // M/L × both colours
		expect(
			result.options.find((o) => o.handle === "colour")?.values,
		).toHaveLength(2);
	});

	it("allowOnly with values for two options requires both", () => {
		const result = resolveAvailability(tenant, product, grant, [
			rule({ mode: "allowOnly", optionValueIds: [SIZE.M, COLOUR.RED] }),
		]);
		expect(result.skus.map((s) => s.id)).toEqual([skuId(SIZE.M, COLOUR.RED)]);
	});

	it("intersects rules across tiers and sources, and prunes dead-end values", () => {
		const result = resolveAvailability(tenant, product, grant, [
			rule({ ...at.organization, mode: "exclude", optionValueIds: [SIZE.S] }),
			rule({
				...at.location,
				source: "customer",
				mode: "exclude",
				skuIds: [skuId(SIZE.M, COLOUR.RED), skuId(SIZE.L, COLOUR.RED)],
			}),
		]);
		expect(result.skus.map((s) => s.id).sort()).toEqual(
			[skuId(SIZE.M, COLOUR.BLACK), skuId(SIZE.L, COLOUR.BLACK)].sort(),
		);
		// Red no longer leads to any SKU, so it is not offered
		expect(result.options.find((o) => o.handle === "colour")?.values).toEqual([
			{ id: COLOUR.BLACK, handle: "black", title: "Black" },
		]);
		expect(
			result.options.find((o) => o.handle === "size")?.values,
		).toHaveLength(2);
		// One colour left: nothing to choose, so it is locked and preselected
		expect(result.options.find((o) => o.handle === "colour")).toMatchObject({
			locked: true,
			defaultValueId: COLOUR.BLACK,
		});
		expect(result.options.find((o) => o.handle === "size")).toMatchObject({
			locked: false,
			defaultValueId: null,
		});
	});

	it("a lower tier cannot widen an allowOnly above it", () => {
		const result = resolveAvailability(tenant, product, grant, [
			rule({ mode: "allowOnly", optionValueIds: [COLOUR.BLACK] }),
			rule({
				...at.location,
				source: "customer",
				mode: "allowOnly",
				optionValueIds: [COLOUR.RED],
			}),
		]);
		expect(result.available).toBe(false);
		expect(result.skus).toEqual([]);
	});

	it("gives the same result whatever order rules arrive in", () => {
		const rules = [
			rule({ ...at.organization, mode: "exclude", optionValueIds: [SIZE.S] }),
			rule({
				...at.location,
				mode: "allowOnly",
				skuIds: [skuId(SIZE.L, COLOUR.RED), skuId(SIZE.S, COLOUR.RED)],
			}),
		];
		const forward = resolveAvailability(tenant, product, grant, rules);
		const backward = resolveAvailability(
			tenant,
			product,
			grant,
			[...rules].reverse(),
		);
		expect(backward.skus).toEqual(forward.skus);
		expect(forward.skus.map((s) => s.id)).toEqual([skuId(SIZE.L, COLOUR.RED)]);
	});

	it("block at any tier makes the product unavailable", () => {
		const result = resolveAvailability(tenant, product, grant, [
			rule({
				...at.location,
				source: "customer",
				mode: "block",
				reason: "Closed",
			}),
		]);
		expect(result.available).toBe(false);
		expect(result.productExclusions).toMatchObject([
			{
				code: "BLOCKED",
				level: "location",
				source: "customer",
				reason: "Closed",
			},
		]);
	});

	it("ignores rules for other tenants, other products and inactive rules", () => {
		const result = resolveAvailability(tenant, product, grant, [
			rule({ mode: "block", scopeId: 999 }),
			rule({ mode: "block", productId: 999 }),
			rule({ mode: "block", status: "archived" }),
		]);
		expect(result.available).toBe(true);
	});

	it("respects tenant, product and catalog status", () => {
		const inactiveOrg = resolveAvailability(
			{ ...tenant, organization: { ...tenant.organization, status: "draft" } },
			product,
			grant,
			[],
		);
		expect(inactiveOrg.productExclusions.map((e) => e.code)).toEqual([
			"TENANT_INACTIVE",
		]);

		const archivedProduct = resolveAvailability(
			tenant,
			{ ...product, status: "archived" },
			grant,
			[],
		);
		expect(archivedProduct.productExclusions.map((e) => e.code)).toEqual([
			"PRODUCT_INACTIVE",
		]);

		const draftRed = resolveAvailability(
			tenant,
			{
				...product,
				options: product.options.map((o) => ({
					...o,
					values: o.values.map((v) =>
						v.id === COLOUR.RED ? { ...v, status: "draft" as const } : v,
					),
				})),
			},
			grant,
			[],
		);
		expect(draftRed.skus).toHaveLength(3);
		expect(draftRed.excludedSkus[0].exclusions[0].code).toBe(
			"CATALOG_INACTIVE",
		);
	});

	it("explains each excluded SKU with the rule and its reason", () => {
		const exclude = rule({
			...at.organization,
			mode: "exclude",
			optionValueIds: [SIZE.S],
			reason: "No smalls in region",
		});
		const result = resolveAvailability(tenant, product, grant, [exclude]);
		expect(result.excludedSkus).toHaveLength(2);
		expect(result.excludedSkus[0].exclusions).toMatchObject([
			{
				code: "VALUE_EXCLUDED",
				ruleId: exclude.id,
				reason: "No smalls in region",
			},
		]);
	});

	it("an allowOnly rule whose selections no longer resolve allows nothing", () => {
		// e.g. the allowed value was deleted and the relationship was cleared
		const emptied = resolveAvailability(tenant, product, grant, [
			rule({ mode: "allowOnly" }),
		]);
		expect(emptied.skus).toEqual([]);
		const unknown = resolveAvailability(tenant, product, grant, [
			rule({ mode: "allowOnly", optionValueIds: [999] }),
		]);
		expect(unknown.skus).toEqual([]);
		expect(unknown.excludedSkus[0].exclusions[0].code).toBe(
			"VALUE_NOT_ALLOWED",
		);
	});

	it("rejects malformed SKUs: two values for one option, or a missing option", () => {
		const malformed: CatalogProduct = {
			...product,
			skus: [
				...product.skus,
				{ id: 1, optionValueIds: [SIZE.M, COLOUR.BLACK, COLOUR.RED] },
				{ id: 2, optionValueIds: [SIZE.M] },
			],
		};
		const result = resolveAvailability(tenant, malformed, grant, [
			rule({ mode: "allowOnly", optionValueIds: [COLOUR.BLACK] }),
		]);
		const ids = result.skus.map((s) => s.id);
		expect(ids).not.toContain(1);
		expect(ids).not.toContain(2);
		expect(ids).toHaveLength(3);
		const reasons = (id: number) =>
			result.excludedSkus
				.find((s) => s.id === id)
				?.exclusions.map((e) => e.code);
		expect(reasons(1)).toContain("SKU_MALFORMED");
		expect(reasons(2)).toContain("SKU_MALFORMED");
	});

	it("an allowOnly rule with any value it cannot resolve allows nothing", () => {
		// "Black and Small" where Small was moved to another product must not
		// quietly become "Black, any size"
		const result = resolveAvailability(tenant, product, grant, [
			rule({ mode: "allowOnly", optionValueIds: [COLOUR.BLACK, 999] }),
		]);
		expect(result.skus).toEqual([]);
	});
});
