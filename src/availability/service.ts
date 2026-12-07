import { createHash } from "node:crypto";
import type { Payload } from "payload";
import { relationId, relationIds } from "@/collections/common";
import type { AvailabilityRule, Product } from "@/payload-types";
import {
	applicableRules,
	type CatalogProduct,
	type Resolution,
	type Rule,
	resolveAvailability,
	type Tenant,
} from "./resolve";

/**
 * Loads tenants, catalog and rules with the Local API and hands them to the
 * pure resolver. These reads run as the system (`overrideAccess` default):
 * callers only ever return resolved availability, never the raw records.
 *
 * Every query uses `pagination: false` with no limit, so nothing is silently
 * cut off: a missing rule would make more SKUs available, not fewer.
 */

export async function loadTenant(
	payload: Payload,
	locationId: number,
): Promise<Tenant | null> {
	// `disableErrors` turns only "not found" into null. A database failure
	// still throws, so callers answer 500 (retry) rather than 404 (gone).
	const location = await payload.findByID({
		collection: "locations",
		id: locationId,
		depth: 2,
		disableErrors: true,
	});
	const organization =
		location && typeof location.organization === "object"
			? location.organization
			: null;
	const client =
		organization && typeof organization.client === "object"
			? organization.client
			: null;
	if (!location || !organization || !client) return null;

	const node = (doc: {
		id: number;
		title: string;
		status: Tenant["client"]["status"];
	}) => ({
		id: doc.id,
		title: doc.title,
		status: doc.status,
	});
	return {
		client: node(client),
		organization: node(organization),
		location: node(location),
	};
}

export async function loadRules(
	payload: Payload,
	tenant: Tenant,
	productId?: number,
): Promise<Array<Rule & { updatedAt: string }>> {
	const { docs } = await payload.find({
		collection: "availabilityRules",
		where: {
			and: [
				{ status: { equals: "active" } },
				{
					or: [
						{ client: { equals: tenant.client.id } },
						{ organization: { equals: tenant.organization.id } },
						{ location: { equals: tenant.location.id } },
					],
				},
				...(productId === undefined
					? []
					: [{ product: { equals: productId } }]),
			],
		},
		pagination: false,
		depth: 0,
	});
	return docs.flatMap((doc) => {
		const rule = toRule(doc);
		return rule ? [{ ...rule, updatedAt: doc.updatedAt }] : [];
	});
}

function toRule(doc: AvailabilityRule): Rule | null {
	const productId = relationId(doc.product);
	const scope =
		doc.client != null
			? { level: "client" as const, scopeId: relationId(doc.client) }
			: doc.organization != null
				? {
						level: "organization" as const,
						scopeId: relationId(doc.organization),
					}
				: { level: "location" as const, scopeId: relationId(doc.location) };
	if (productId === null || scope.scopeId === null) return null;
	return {
		id: doc.id,
		level: scope.level,
		scopeId: scope.scopeId,
		productId,
		source: doc.source,
		status: doc.status,
		mode: doc.mode,
		optionValueIds: relationIds(doc.optionValues),
		skuIds: relationIds(doc.skus),
		reason: doc.reason ?? null,
	};
}

/** Loads options, values and SKUs for several products in three queries. */
export async function loadCatalog(
	payload: Payload,
	products: Product[],
): Promise<Map<number, CatalogProduct>> {
	const catalog = new Map<number, CatalogProduct>();
	if (products.length === 0) return catalog;
	const productIds = products.map((product) => product.id);

	const [options, skus] = await Promise.all([
		payload.find({
			collection: "productOptions",
			where: { product: { in: productIds } },
			pagination: false,
			sort: "id",
			depth: 0,
		}),
		payload.find({
			collection: "skus",
			where: { product: { in: productIds } },
			pagination: false,
			sort: "id",
			depth: 0,
		}),
	]);
	const values =
		options.docs.length === 0
			? { docs: [] }
			: await payload.find({
					collection: "productOptionValues",
					where: { productOption: { in: options.docs.map((o) => o.id) } },
					pagination: false,
					sort: "id",
					depth: 0,
				});

	// Group once so assembly stays linear in the number of records
	const groupBy = <T, K>(items: T[], key: (item: T) => K | null) => {
		const groups = new Map<K, T[]>();
		for (const item of items) {
			const k = key(item);
			if (k === null) continue;
			const group = groups.get(k);
			if (group) group.push(item);
			else groups.set(k, [item]);
		}
		return groups;
	};
	const optionsByProduct = groupBy(options.docs, (o) => relationId(o.product));
	const valuesByOption = groupBy(values.docs, (v) =>
		relationId(v.productOption),
	);
	const skusByProduct = groupBy(skus.docs, (s) => relationId(s.product));

	for (const product of products) {
		catalog.set(product.id, {
			id: product.id,
			handle: product.handle,
			title: product.title,
			status: product.status,
			attributes: product.attributes,
			options: (optionsByProduct.get(product.id) ?? []).map((option) => ({
				id: option.id,
				handle: option.handle,
				title: option.title,
				status: option.status,
				values: (valuesByOption.get(option.id) ?? []).map((value) => ({
					id: value.id,
					handle: value.handle,
					title: value.title,
					status: value.status,
				})),
			})),
			skus: (skusByProduct.get(product.id) ?? []).map((sku) => ({
				id: sku.id,
				optionValueIds: relationIds(sku.productOptionValues),
			})),
		});
	}
	return catalog;
}

/**
 * A short hash of everything that decides what can be sold: the rules that
 * applied (id and last edit) and the SKUs that came out available, with their
 * option values. Store it with a quote; if it differs at bind time, either a
 * rule or the catalog changed in between (for example a SKU or option value
 * was archived), and the selection should be checked again.
 */
export function availabilityVersion(
	rules: Array<{ id: number; updatedAt: string }>,
	resolution: Resolution,
): string {
	const ruleKey = rules
		.map((rule) => `${rule.id}@${rule.updatedAt}`)
		.sort()
		.join(",");
	const skuKey = resolution.skus
		.map(
			(sku) =>
				`${sku.id}=${[...sku.optionValueIds].sort((a, b) => a - b).join(".")}`,
		)
		.sort()
		.join(",");
	return createHash("sha256")
		.update(`rules:${ruleKey}|skus:${skuKey}`)
		.digest("hex")
		.slice(0, 16);
}

/** Resolves one product and computes its availability version. */
function resolveWithVersion(
	tenant: Tenant,
	product: CatalogProduct,
	rules: Array<Rule & { updatedAt: string }>,
): LocationProduct {
	const resolution = resolveAvailability(tenant, product, rules);
	return {
		tenant,
		product,
		resolution,
		availabilityVersion: availabilityVersion(
			applicableRules(tenant, product.id, rules),
			resolution,
		),
	};
}

export interface LocationProduct {
	tenant: Tenant;
	product: CatalogProduct;
	resolution: Resolution;
	availabilityVersion: string;
}

/** All products a location can sell. */
export async function getLocationProducts(
	payload: Payload,
	locationId: number,
): Promise<{ tenant: Tenant; products: LocationProduct[] } | null> {
	const tenant = await loadTenant(payload, locationId);
	if (!tenant) return null;

	const rules = await loadRules(payload, tenant);
	// Only products the client is entitled to can be available, and a block
	// anywhere in the chain makes a product unavailable, so load just the rest.
	const blocked = new Set(
		rules.filter((rule) => rule.mode === "block").map((rule) => rule.productId),
	);
	const entitled = [
		...new Set(
			rules
				.filter((rule) => rule.level === "client" && rule.source === "internal")
				.map((rule) => rule.productId),
		),
	].filter((productId) => !blocked.has(productId));
	if (entitled.length === 0) return { tenant, products: [] };

	const { docs: productDocs } = await payload.find({
		collection: "products",
		where: { id: { in: entitled } },
		pagination: false,
		depth: 0,
		sort: "title",
	});
	const catalog = await loadCatalog(payload, productDocs);

	const products = productDocs.flatMap((doc) => {
		const product = catalog.get(doc.id);
		if (!product) return [];
		const resolved = resolveWithVersion(tenant, product, rules);
		return resolved.resolution.available ? [resolved] : [];
	});
	return { tenant, products };
}

/** One product at a location, resolved, whether or not it is available. */
export async function getLocationProduct(
	payload: Payload,
	locationId: number,
	productHandle: string,
): Promise<LocationProduct | null> {
	const [tenant, productResult] = await Promise.all([
		loadTenant(payload, locationId),
		payload.find({
			collection: "products",
			where: { handle: { equals: productHandle } },
			limit: 1,
			depth: 0,
		}),
	]);
	const productDoc = productResult.docs[0];
	if (!tenant || !productDoc) return null;

	const [rules, catalog] = await Promise.all([
		loadRules(payload, tenant, productDoc.id),
		loadCatalog(payload, [productDoc]),
	]);
	const product = catalog.get(productDoc.id);
	if (!product) return null;

	return resolveWithVersion(tenant, product, rules);
}
