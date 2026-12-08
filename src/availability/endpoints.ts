import type { Endpoint, PayloadRequest } from "payload";
import { isInternal } from "@/access/tenancy";
import { isTenantActive, type Resolution, type Tenant } from "./resolve";
import { getLocationProduct, getLocationProducts } from "./service";

/**
 * Public, read-only configurator API for end users, mounted under /api:
 *
 *   GET  /api/v1/locations/:locationId/products
 *   GET  /api/v1/locations/:locationId/products/:productHandle[?explain=true]
 *   POST /api/v1/locations/:locationId/products/:productHandle/validate
 *
 * Responses only contain resolved availability. Rules, their reasons and the
 * reason a product is unavailable are only returned to internal users with
 * `?explain=true`. Rules themselves are managed through the standard
 * /api/availabilityRules collection API, which enforces access control.
 */

const notFound = (message: string) =>
	Response.json({ error: message }, { status: 404 });

const parseLocationId = (req: PayloadRequest): number | null => {
	const raw = String(req.routeParams?.locationId ?? "");
	return /^\d+$/.test(raw) ? Number(raw) : null;
};

const productHandleOf = (req: PayloadRequest): string =>
	String(req.routeParams?.productHandle ?? "");

const locationJson = (tenant: Tenant) => ({
	id: tenant.location.id,
	title: tenant.location.title,
});

const explainJson = (resolution: Resolution) => ({
	productExclusions: resolution.productExclusions,
	excludedSkus: resolution.excludedSkus,
});

/** `null` when explain was not asked for, otherwise an error Response or `true`. */
const checkExplain = (req: PayloadRequest): Response | true | null => {
	if (
		new URL(req.url ?? "http://localhost").searchParams.get("explain") !==
		"true"
	) {
		return null;
	}
	if (!req.user) {
		return Response.json({ error: "Sign in to use explain." }, { status: 401 });
	}
	if (!isInternal(req.user)) {
		return Response.json(
			{ error: "Explain is only available to internal users." },
			{ status: 403 },
		);
	}
	return true;
};

export const listLocationProducts: Endpoint = {
	path: "/v1/locations/:locationId/products",
	method: "get",
	handler: async (req) => {
		const locationId = parseLocationId(req);
		const result =
			locationId === null
				? null
				: await getLocationProducts(req.payload, locationId);
		// A location that is not active (or whose organization or client is
		// not) sells nothing. It gets the same 404 as an unknown location, so
		// the public API does not list draft or archived locations by ID.
		if (!result || !isTenantActive(result.tenant)) {
			return notFound("Location not found.");
		}

		return Response.json({
			location: locationJson(result.tenant),
			products: result.products.map(
				({ product, resolution, availabilityVersion }) => ({
					id: product.id,
					handle: product.handle,
					title: product.title,
					attributes: product.attributes,
					skuCount: resolution.skus.length,
					options: resolution.options.map((option) => ({
						handle: option.handle,
						title: option.title,
						locked: option.locked,
						valueCount: option.values.length,
					})),
					availabilityVersion,
				}),
			),
		});
	},
};

export const getLocationProductEndpoint: Endpoint = {
	path: "/v1/locations/:locationId/products/:productHandle",
	method: "get",
	handler: async (req) => {
		const explain = checkExplain(req);
		if (explain instanceof Response) return explain;

		const locationId = parseLocationId(req);
		const result =
			locationId === null
				? null
				: await getLocationProduct(
						req.payload,
						locationId,
						productHandleOf(req),
					);
		// End users get the same 404 for "no such product" and "not sold here",
		// so the API does not reveal what other clients can buy.
		if (!result || (!result.resolution.available && !explain)) {
			return notFound("Product not available at this location.");
		}

		const { tenant, product, resolution, availabilityVersion } = result;
		return Response.json({
			location: locationJson(tenant),
			product: {
				id: product.id,
				handle: product.handle,
				title: product.title,
				attributes: product.attributes,
			},
			available: resolution.available,
			options: resolution.options,
			skus: resolution.skus,
			availabilityVersion,
			...(explain ? { explain: explainJson(resolution) } : {}),
		});
	},
};

export const validateLocationSku: Endpoint = {
	path: "/v1/locations/:locationId/products/:productHandle/validate",
	method: "post",
	handler: async (req) => {
		const explain = checkExplain(req);
		if (explain instanceof Response) return explain;

		let body: { skuId?: unknown; availabilityVersion?: unknown };
		try {
			body = (await req.json?.()) ?? {};
		} catch {
			return Response.json({ error: "Body must be JSON." }, { status: 400 });
		}
		if (typeof body.skuId !== "number" || !Number.isInteger(body.skuId)) {
			return Response.json(
				{ error: '"skuId" must be an integer.' },
				{ status: 400 },
			);
		}

		const locationId = parseLocationId(req);
		const result =
			locationId === null
				? null
				: await getLocationProduct(
						req.payload,
						locationId,
						productHandleOf(req),
					);
		// Match GET: return the same 404 for unknown and unavailable products so
		// public callers cannot probe which product handles exist globally.
		if (!result || (!result.resolution.available && !explain)) {
			return notFound("Product not available at this location.");
		}

		const { resolution, availabilityVersion } = result;
		const skuId = body.skuId;
		const sku = resolution.skus.find((s) => s.id === skuId) ?? null;
		return Response.json({
			valid: sku !== null,
			sku,
			availabilityVersion,
			...(typeof body.availabilityVersion === "string"
				? {
						availabilityChanged:
							body.availabilityVersion !== availabilityVersion,
					}
				: {}),
			...(explain
				? {
						explain: {
							productExclusions: resolution.productExclusions,
							exclusions:
								resolution.excludedSkus.find((s) => s.id === skuId)
									?.exclusions ??
								(sku
									? []
									: [
											{
												code: "CATALOG_INACTIVE",
												message: "Not a SKU of this product.",
											},
										]),
						},
					}
				: {}),
		});
	},
};

export const availabilityEndpoints: Endpoint[] = [
	listLocationProducts,
	getLocationProductEndpoint,
	validateLocationSku,
];
