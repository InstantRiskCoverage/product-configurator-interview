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
	const location = await payload
		.findByID({ collection: "locations", id: locationId, depth: 2 })
		.catch(() => null);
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

	for (const product of products) {
		catalog.set(product.id, {
			id: product.id,
			handle: product.handle,
			title: product.title,
			status: product.status,
			attributes: product.attributes,
			options: options.docs
				.filter((option) => relationId(option.product) === product.id)
				.map((option) => ({
					id: option.id,
					handle: option.handle,
					title: option.title,
					status: option.status,
					values: values.docs
						.filter((value) => relationId(value.productOption) === option.id)
						.map((value) => ({
							id: value.id,
							handle: value.handle,
							title: value.title,
							status: value.status,
						})),
				})),
			skus: skus.docs
				.filter((sku) => relationId(sku.product) === product.id)
				.map((sku) => ({
					id: sku.id,
					optionValueIds: relationIds(sku.productOptionValues),
				})),
		});
	}
	return catalog;
}

/**
 * A short hash of the rules that applied. Store it with a quote; if it differs
 * at bind time, the rules changed in between and the selection should be
 * re-validated or the quote re-issued.
 */
export function rulesVersion(
	rules: Array<{ id: number; updatedAt: string }>,
): string {
	const key = rules
		.map((rule) => `${rule.id}@${rule.updatedAt}`)
		.sort()
		.join(",");
	return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export interface LocationProduct {
	tenant: Tenant;
	product: CatalogProduct;
	resolution: Resolution;
	rulesVersion: string;
}

/** All products a location can sell. */
export async function getLocationProducts(
	payload: Payload,
	locationId: number,
): Promise<{ tenant: Tenant; products: LocationProduct[] } | null> {
	const tenant = await loadTenant(payload, locationId);
	if (!tenant) return null;

	const rules = await loadRules(payload, tenant);
	// Only products the client is entitled to can be available, so load just those.
	const entitled = [
		...new Set(
			rules
				.filter((rule) => rule.level === "client" && rule.source === "internal")
				.map((rule) => rule.productId),
		),
	];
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
		const resolution = resolveAvailability(tenant, product, rules);
		if (!resolution.available) return [];
		const used = applicableRules(tenant, product.id, rules);
		return [
			{
				tenant,
				product,
				resolution,
				rulesVersion: rulesVersion(used),
			},
		];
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

	return {
		tenant,
		product,
		resolution: resolveAvailability(tenant, product, rules),
		rulesVersion: rulesVersion(applicableRules(tenant, product.id, rules)),
	};
}
