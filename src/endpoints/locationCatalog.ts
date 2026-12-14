import type { Endpoint, PayloadRequest, Where } from "payload";
import { relationId } from "../utilities/relationId";

/**
 * Read-only catalog endpoints scoped to a location.
 *
 *   GET /api/v1/locations/:locationId/products
 *   GET /api/v1/locations/:locationId/products/:productId
 *
 * Rules (see docs/architecture/location-product-catalog-plan.md):
 * - A logged-in `Users` account (session or API key) is required. These are
 *   admin-panel users; there is no customer account type.
 * - A location is served only if it, its organization and its client are `active`.
 * - Only `active` products, options, option values and links are returned.
 * - Per option: if the link has a restriction row for the option, only its active
 *   values are offered; otherwise all active values (interim behaviour).
 * - A restricted option whose values are all inactive is returned with `values: []`.
 *
 * Access is not scoped by client or organization: no collection defines custom
 * read access, so every logged-in user can read every location's catalog. Queries
 * still run with `overrideAccess: false` and the incoming `req`, so access rules
 * added later apply automatically.
 */

export type CatalogItem = {
	id: number;
	handle: string;
	title: string;
};

export type LocationSummary = {
	id: number;
	title: string;
};

export type LocationProductsResponse = {
	location: LocationSummary;
	products: CatalogItem[];
};

export type CatalogOption = CatalogItem & {
	values: CatalogItem[];
};

export type LocationProductOptionsResponse = {
	location: LocationSummary;
	product: CatalogItem;
	options: CatalogOption[];
};

const isActive: Where = { status: { equals: "active" } };

const isDefined = <T>(value: T | undefined): value is T => value !== undefined;

const toCatalogItem = ({ id, handle, title }: CatalogItem): CatalogItem => ({
	id,
	handle,
	title,
});

/**
 * Resolves a location that may be served: the location, its organization and
 * its client must all be active. Returns `null` otherwise.
 */
const findServedLocation = async (
	req: PayloadRequest,
	locationId: number,
): Promise<LocationSummary | null> => {
	const { docs } = await req.payload.find({
		collection: "locations",
		where: {
			and: [
				{ id: { equals: locationId } },
				isActive,
				{ "organization.status": { equals: "active" } },
				{ "organization.client.status": { equals: "active" } },
			],
		},
		select: { title: true },
		depth: 0,
		joins: false,
		limit: 1,
		overrideAccess: false,
		req,
	});
	const location = docs[0];
	return location ? { id: location.id, title: location.title } : null;
};

/**
 * Active products offered at a location.
 * Returns `null` when the location cannot be served (see `findServedLocation`).
 */
export const getLocationProducts = async (
	req: PayloadRequest,
	locationId: number,
): Promise<LocationProductsResponse | null> => {
	const location = await findServedLocation(req, locationId);
	if (!location) return null;

	const links = await req.payload.find({
		collection: "locationProducts",
		where: { and: [{ location: { equals: locationId } }, isActive] },
		select: { product: true },
		depth: 0,
		pagination: false,
		overrideAccess: false,
		req,
	});
	const productIds = links.docs
		.map((link) => relationId(link.product))
		.filter(isDefined);
	if (productIds.length === 0) return { location, products: [] };

	const products = await req.payload.find({
		collection: "products",
		where: { and: [{ id: { in: productIds } }, isActive] },
		select: { handle: true, title: true },
		depth: 0,
		joins: false,
		pagination: false,
		sort: "id",
		overrideAccess: false,
		req,
	});

	return { location, products: products.docs.map(toCatalogItem) };
};

/**
 * Active options of a product, with the option values offered at the location.
 * Returns `null` when the location cannot be served, or the product or link is
 * missing or inactive.
 */
export const getLocationProductOptions = async (
	req: PayloadRequest,
	locationId: number,
	productId: number,
): Promise<LocationProductOptionsResponse | null> => {
	const location = await findServedLocation(req, locationId);
	if (!location) return null;

	const productResult = await req.payload.find({
		collection: "products",
		where: { and: [{ id: { equals: productId } }, isActive] },
		select: { handle: true, title: true },
		depth: 0,
		joins: false,
		limit: 1,
		overrideAccess: false,
		req,
	});
	const productDoc = productResult.docs[0];
	if (!productDoc) return null;
	const product = toCatalogItem(productDoc);

	const linkResult = await req.payload.find({
		collection: "locationProducts",
		where: {
			and: [
				{ location: { equals: locationId } },
				{ product: { equals: productId } },
				isActive,
			],
		},
		// No `select` here: selecting `optionRestrictions` drops the hasMany
		// `values` nested inside the array rows (observed with the SQLite adapter).
		depth: 0,
		limit: 1,
		overrideAccess: false,
		req,
	});
	const link = linkResult.docs[0];
	if (!link) return null;

	const options = await req.payload.find({
		collection: "productOptions",
		where: { and: [{ product: { equals: productId } }, isActive] },
		select: { handle: true, title: true },
		depth: 0,
		joins: false,
		pagination: false,
		sort: "id",
		overrideAccess: false,
		req,
	});
	if (options.docs.length === 0) return { location, product, options: [] };

	const values = await req.payload.find({
		collection: "productOptionValues",
		where: {
			and: [
				{ productOption: { in: options.docs.map((option) => option.id) } },
				isActive,
			],
		},
		select: { handle: true, title: true, productOption: true },
		depth: 0,
		joins: false,
		pagination: false,
		sort: "id",
		overrideAccess: false,
		req,
	});

	// Option id → value ids allowed by the link's restriction row for that option.
	const restrictedValueIds = new Map(
		(link.optionRestrictions ?? []).map((row) => [
			relationId(row.option),
			new Set(row.values.map(relationId).filter(isDefined)),
		]),
	);

	return {
		location,
		product,
		options: options.docs.map((option) => {
			const allowed = restrictedValueIds.get(option.id);
			return {
				...toCatalogItem(option),
				values: values.docs
					.filter(
						(value) =>
							relationId(value.productOption) === option.id &&
							(allowed === undefined || allowed.has(value.id)),
					)
					.map(toCatalogItem),
			};
		}),
	};
};

/** Parses a path segment as a positive integer id; `null` if invalid. */
export const parseId = (raw: unknown): number | null => {
	if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) return null;
	const id = Number(raw);
	return Number.isSafeInteger(id) ? id : null;
};

/** Error body in Payload's standard REST error shape. */
const errorResponse = (status: number, message: string): Response =>
	Response.json({ errors: [{ message }] }, { status });

export const locationProductsHandler = async (
	req: PayloadRequest,
): Promise<Response> => {
	if (!req.user) return errorResponse(401, "Unauthorized");

	const locationId = parseId(req.routeParams?.locationId);
	if (locationId === null) return errorResponse(400, "Invalid location id");

	const result = await getLocationProducts(req, locationId);
	if (!result) return errorResponse(404, "Location not found");

	return Response.json(result);
};

export const locationProductOptionsHandler = async (
	req: PayloadRequest,
): Promise<Response> => {
	if (!req.user) return errorResponse(401, "Unauthorized");

	const locationId = parseId(req.routeParams?.locationId);
	if (locationId === null) return errorResponse(400, "Invalid location id");
	const productId = parseId(req.routeParams?.productId);
	if (productId === null) return errorResponse(400, "Invalid product id");

	const result = await getLocationProductOptions(req, locationId, productId);
	if (!result) {
		return errorResponse(404, "Product not offered at this location");
	}

	return Response.json(result);
};

export const locationCatalogEndpoints: Endpoint[] = [
	{
		path: "/v1/locations/:locationId/products",
		method: "get",
		handler: locationProductsHandler,
	},
	{
		path: "/v1/locations/:locationId/products/:productId",
		method: "get",
		handler: locationProductOptionsHandler,
	},
];
