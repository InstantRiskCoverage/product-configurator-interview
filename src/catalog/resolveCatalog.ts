import type { Payload, PayloadRequest } from "payload";
import type {
	Client,
	ClientCatalog,
	Location,
	Organization,
	Product,
	ProductOption,
	ProductOptionValue,
	Skus,
} from "../payload-types";

export type CatalogScope = "client" | "organization" | "location";

type Ref = number | { id: number } | null | undefined;

const toId = (value: Ref): number | undefined =>
	value === null || value === undefined
		? undefined
		: typeof value === "object"
			? value.id
			: value;

const toIds = (values: Ref[] | null | undefined): number[] =>
	(values ?? []).map(toId).filter((id): id is number => id !== undefined);

type Rule = ClientCatalog["organizations"][number];

export type CatalogOptionValue = { id: number; handle: string; title: string };
export type CatalogOption = {
	id: number;
	handle: string;
	title: string;
	values: CatalogOptionValue[];
};
export type CatalogSku = { id: number; optionValues: string[] };
export type CatalogLocation = { id: number; title: string };
export type CatalogOrganizationEntry = {
	id: number;
	handle: string;
	title: string;
	locations: CatalogLocation[];
	skuIds: number[];
};
export type CatalogProduct = {
	id: number;
	handle: string;
	title: string;
	options: CatalogOption[];
	skus: CatalogSku[];
	locations?: CatalogLocation[];
	organizations?: CatalogOrganizationEntry[];
};

export type CatalogResponse = {
	scope: CatalogScope;
	client: { id: number; handle: string; title: string };
	organization?: { id: number; handle: string; title: string };
	location?: { id: number; title: string };
	products: CatalogProduct[];
};

const byId = <T extends { id: number }>(items: T[]): Map<number, T> =>
	new Map(items.map((item) => [item.id, item]));

const ids = (docs: Array<{ id: number }>): number[] => docs.map((d) => d.id);

/**
 * Resolves the catalog visible at a client, organization or location.
 * Returns `null` when the scope record does not exist.
 *
 * Rules:
 * - Only active catalog rows, products, options and option values count.
 *   A SKU is available only if every one of its option values is active.
 * - A draft or archived client, organization or location has an empty catalog.
 * - Empty `locations` on a rule means every active location of the organization.
 * - Empty `skus` on a rule falls back to the row's client-wide `skus`, then to
 *   every available SKU of the product.
 */
export async function resolveCatalog(
	payload: Payload,
	scope: CatalogScope,
	scopeId: number,
	req?: PayloadRequest,
): Promise<CatalogResponse | null> {
	const getDoc = async <T>(
		collection: "clients" | "organizations" | "locations",
		id: number,
	): Promise<T | null> =>
		(await payload.findByID({
			collection,
			id,
			depth: 0,
			req,
			disableErrors: true,
		})) as T | null;

	let location: Location | null = null;
	let organization: Organization | null = null;
	let client: Client | null = null;

	if (scope === "location") {
		location = await getDoc<Location>("locations", scopeId);
		if (!location) return null;
		organization = await getDoc<Organization>(
			"organizations",
			toId(location.organization) as number,
		);
		if (!organization) return null;
		client = await getDoc<Client>(
			"clients",
			toId(organization.client) as number,
		);
	} else if (scope === "organization") {
		organization = await getDoc<Organization>("organizations", scopeId);
		if (!organization) return null;
		client = await getDoc<Client>(
			"clients",
			toId(organization.client) as number,
		);
	} else {
		client = await getDoc<Client>("clients", scopeId);
	}
	if (!client) return null;

	const response: CatalogResponse = {
		scope,
		client: { id: client.id, handle: client.handle, title: client.title },
		...(organization && {
			organization: {
				id: organization.id,
				handle: organization.handle,
				title: organization.title,
			},
		}),
		...(location && { location: { id: location.id, title: location.title } }),
		products: [],
	};

	const scopeIsActive = [client, organization, location].every(
		(entity) => !entity || entity.status === "active",
	);
	if (!scopeIsActive) return response;

	const catalogs = (
		await payload.find({
			collection: "clientCatalogs",
			where: {
				and: [
					{ client: { equals: client.id } },
					{ status: { equals: "active" } },
				],
			},
			limit: 0,
			pagination: false,
			depth: 0,
			req,
		})
	).docs;

	const selectRules = (row: ClientCatalog): Rule[] =>
		(row.organizations ?? []).filter((rule) => {
			const ruleOrgId = toId(rule.organization);
			if (scope === "client") return true;
			if (ruleOrgId !== organization?.id) return false;
			if (scope === "organization") return true;
			const ruleLocations = toIds(rule.locations);
			return (
				ruleLocations.length === 0 ||
				ruleLocations.includes(location?.id as number)
			);
		});

	const candidates = catalogs
		.map((row) => ({ row, rules: selectRules(row) }))
		.filter(({ rules }) => rules.length > 0);
	if (candidates.length === 0) return response;

	const productRows = (
		await payload.find({
			collection: "products",
			where: {
				and: [
					{ id: { in: candidates.map(({ row }) => toId(row.product)) } },
					{ status: { equals: "active" } },
				],
			},
			limit: 0,
			pagination: false,
			depth: 0,
			req,
		})
	).docs as Product[];
	if (productRows.length === 0) return response;
	const productById = byId(productRows);
	const productIds = ids(productRows);

	const optionRows = (
		await payload.find({
			collection: "productOptions",
			where: {
				and: [
					{ product: { in: productIds } },
					{ status: { equals: "active" } },
				],
			},
			limit: 0,
			pagination: false,
			depth: 0,
			req,
		})
	).docs as ProductOption[];

	const valueRows = optionRows.length
		? ((
				await payload.find({
					collection: "productOptionValues",
					where: {
						and: [
							{ productOption: { in: ids(optionRows) } },
							{ status: { equals: "active" } },
						],
					},
					limit: 0,
					pagination: false,
					depth: 0,
					req,
				})
			).docs as ProductOptionValue[])
		: [];
	const valueById = byId(valueRows);

	const skuRows = (
		await payload.find({
			collection: "skus",
			where: { product: { in: productIds } },
			limit: 0,
			pagination: false,
			depth: 0,
			req,
		})
	).docs as Skus[];
	const availableSkuById = new Map(
		skuRows
			.filter((sku) =>
				toIds(sku.productOptionValues).every((valueId) =>
					valueById.has(valueId),
				),
			)
			.map((sku) => [sku.id, sku]),
	);

	const organizationIds = [
		...new Set(
			candidates.flatMap(({ rules }) =>
				rules.map((rule) => toId(rule.organization) as number),
			),
		),
	];
	const orgRows = (
		await payload.find({
			collection: "organizations",
			where: {
				and: [
					{ id: { in: organizationIds } },
					{ status: { equals: "active" } },
				],
			},
			limit: 0,
			pagination: false,
			depth: 0,
			req,
		})
	).docs as Organization[];
	const orgById = byId(orgRows);

	const locationRows =
		scope === "location"
			? []
			: ((
					await payload.find({
						collection: "locations",
						where: {
							and: [
								{ organization: { in: organizationIds } },
								{ status: { equals: "active" } },
							],
						},
						limit: 0,
						pagination: false,
						depth: 0,
						req,
					})
				).docs as Location[]);

	const locationsOf = (rule: Rule): CatalogLocation[] => {
		const orgId = toId(rule.organization) as number;
		const chosen = toIds(rule.locations);
		return locationRows
			.filter(
				(row) =>
					toId(row.organization) === orgId &&
					(chosen.length === 0 || chosen.includes(row.id)),
			)
			.map((row) => ({ id: row.id, title: row.title }))
			.sort((a, b) => a.id - b.id);
	};

	const effectiveSkuIds = (row: ClientCatalog, rule: Rule): number[] => {
		const productId = toId(row.product) as number;
		const ruleSkus = toIds(rule.skus);
		const clientSkus = toIds(row.skus);
		const wanted =
			ruleSkus.length > 0
				? ruleSkus
				: clientSkus.length > 0
					? clientSkus
					: [...availableSkuById.values()]
							.filter((sku) => toId(sku.product) === productId)
							.map((sku) => sku.id);
		return wanted.filter((id) => availableSkuById.has(id));
	};

	const toCatalogSku = (id: number): CatalogSku => {
		const sku = availableSkuById.get(id) as Skus;
		return {
			id,
			optionValues: toIds(sku.productOptionValues).map(
				(valueId) => (valueById.get(valueId) as ProductOptionValue).handle,
			),
		};
	};

	const optionsFor = (productId: number, skuIds: number[]): CatalogOption[] => {
		const usedValueIds = new Set(
			skuIds.flatMap((id) =>
				toIds((availableSkuById.get(id) as Skus).productOptionValues),
			),
		);
		return optionRows
			.filter((option) => toId(option.product) === productId)
			.map((option) => ({
				id: option.id,
				handle: option.handle,
				title: option.title,
				values: valueRows
					.filter(
						(value) =>
							toId(value.productOption) === option.id &&
							usedValueIds.has(value.id),
					)
					.map((value) => ({
						id: value.id,
						handle: value.handle,
						title: value.title,
					}))
					.sort((a, b) => a.id - b.id),
			}))
			.filter((option) => option.values.length > 0)
			.sort((a, b) => a.id - b.id);
	};

	for (const { row, rules } of candidates) {
		const product = productById.get(toId(row.product) as number);
		if (!product) continue;

		const perRule = rules
			.filter((rule) => orgById.has(toId(rule.organization) as number))
			.map((rule) => ({ rule, skuIds: effectiveSkuIds(row, rule) }))
			.filter(({ skuIds }) => skuIds.length > 0);
		if (perRule.length === 0) continue;

		const unionSkuIds = [
			...new Set(perRule.flatMap(({ skuIds }) => skuIds)),
		].sort((a, b) => a - b);

		const entry: CatalogProduct = {
			id: product.id,
			handle: product.handle,
			title: product.title,
			options: optionsFor(product.id, unionSkuIds),
			skus: unionSkuIds.map(toCatalogSku),
		};

		if (scope === "organization") {
			const locationsById = new Map<number, CatalogLocation>();
			for (const { rule } of perRule) {
				for (const location of locationsOf(rule)) {
					locationsById.set(location.id, location);
				}
			}
			entry.locations = [...locationsById.values()].sort((a, b) => a.id - b.id);
		}
		if (scope === "client") {
			entry.organizations = perRule.map(({ rule, skuIds }) => {
				const org = orgById.get(
					toId(rule.organization) as number,
				) as Organization;
				return {
					id: org.id,
					handle: org.handle,
					title: org.title,
					locations: locationsOf(rule),
					skuIds: [...skuIds].sort((a, b) => a - b),
				};
			});
		}
		response.products.push(entry);
	}

	response.products.sort((a, b) => a.id - b.id);
	return response;
}
