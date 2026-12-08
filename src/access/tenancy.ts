import type { Access, PayloadRequest, TypedUser, Where } from "payload";
import {
	readScope,
	SCOPE_COLLECTION,
	type ScopeRef,
} from "@/collections/common";

/**
 * Two kinds of users:
 *
 * - `internal`: IRC staff. Full access to tenants, catalog and every
 *   availability rule.
 * - `customer`: a client's staff, bound to one client, organization or
 *   location. They can read that part of the tenant tree and manage their own
 *   (`source: "customer"`) availability rules inside it.
 *
 * Users created before roles existed have no role; they were all staff, so a
 * missing role counts as internal.
 */
export type UserRole = "internal" | "customer";

type MaybeUser = TypedUser | null | undefined;

export const isInternal = (user: MaybeUser): boolean =>
	Boolean(user) && (user as { role?: UserRole | null }).role !== "customer";

export const isCustomer = (user: MaybeUser): boolean =>
	Boolean(user) && (user as { role?: UserRole | null }).role === "customer";

export interface TenantIds {
	clients: number[];
	organizations: number[];
	locations: number[];
}

export interface CustomerTenancy {
	scope: ScopeRef;
	/** Tenants the customer can see: their scope, its ancestors and descendants. */
	readable: TenantIds;
	/** Tenants the customer can attach rules to: their scope and its descendants. */
	manageable: TenantIds;
}

const EMPTY: TenantIds = { clients: [], organizations: [], locations: [] };

const CONTEXT_KEY = "customerTenancy";

/**
 * Resolves the tenant IDs a customer user may read and manage. Cached on the
 * request so access functions for several collections share one lookup.
 */
export async function getCustomerTenancy(
	req: PayloadRequest,
): Promise<CustomerTenancy | null> {
	if (!isCustomer(req.user)) return null;
	const cached = req.context[CONTEXT_KEY] as CustomerTenancy | null | undefined;
	if (cached !== undefined) return cached;

	const tenancy = await computeTenancy(req);
	req.context[CONTEXT_KEY] = tenancy;
	return tenancy;
}

async function computeTenancy(
	req: PayloadRequest,
): Promise<CustomerTenancy | null> {
	let scope: ScopeRef | null;
	try {
		scope = readScope(req.user as unknown as Record<string, unknown>);
	} catch {
		return null;
	}
	if (!scope) return null;

	const { payload } = req;
	const idsOf = (docs: Array<{ id: number }>) => docs.map((doc) => doc.id);

	if (scope.level === "client") {
		const organizations = idsOf(
			(
				await payload.find({
					collection: "organizations",
					where: { client: { equals: scope.id } },
					pagination: false,
					depth: 0,
					select: {},
					req,
				})
			).docs,
		);
		const locations =
			organizations.length === 0
				? []
				: idsOf(
						(
							await payload.find({
								collection: "locations",
								where: { organization: { in: organizations } },
								pagination: false,
								depth: 0,
								select: {},
								req,
							})
						).docs,
					);
		const ids = { clients: [scope.id], organizations, locations };
		return { scope, readable: ids, manageable: ids };
	}

	if (scope.level === "organization") {
		const organization = await payload.findByID({
			collection: "organizations",
			id: scope.id,
			depth: 0,
			disableErrors: true,
			req,
		});
		if (!organization) return { scope, readable: EMPTY, manageable: EMPTY };
		const locations = idsOf(
			(
				await payload.find({
					collection: "locations",
					where: { organization: { equals: scope.id } },
					pagination: false,
					depth: 0,
					select: {},
					req,
				})
			).docs,
		);
		return {
			scope,
			readable: {
				clients: [organization.client as number],
				organizations: [scope.id],
				locations,
			},
			manageable: { clients: [], organizations: [scope.id], locations },
		};
	}

	const location = await payload.findByID({
		collection: "locations",
		id: scope.id,
		depth: 1,
		disableErrors: true,
		req,
	});
	const organization =
		location && typeof location.organization === "object"
			? location.organization
			: null;
	if (!location || !organization) {
		return { scope, readable: EMPTY, manageable: EMPTY };
	}
	return {
		scope,
		readable: {
			clients: [organization.client as number],
			organizations: [organization.id],
			locations: [scope.id],
		},
		manageable: { clients: [], organizations: [], locations: [scope.id] },
	};
}

/** `{ id in ids }`, or `false` when there is nothing to match. */
const idIn = (ids: number[]): Where | false =>
	ids.length > 0 ? { id: { in: ids } } : false;

export const authenticated: Access = ({ req }) => Boolean(req.user);

export const internalOnly: Access = ({ req }) => isInternal(req.user);

/** Read access for a tenant collection: internal sees all, customers their tree. */
export const tenantRead =
	(collection: keyof TenantIds): Access =>
	async ({ req }) => {
		if (!req.user) return false;
		if (isInternal(req.user)) return true;
		const tenancy = await getCustomerTenancy(req);
		return tenancy ? idIn(tenancy.readable[collection]) : false;
	};

/**
 * Products the customer's client is entitled to: those with an active internal
 * client-level grant (`allowAll`) and no active internal client-level block. A client block
 * stops the product at every location, so it wins over the grant, as it does
 * in the resolver. Cached on the request.
 */
export async function getEntitledProducts(
	req: PayloadRequest,
): Promise<number[]> {
	const cached = req.context.entitledProducts as number[] | undefined;
	if (cached) return cached;
	const tenancy = await getCustomerTenancy(req);
	const clientId = tenancy?.readable.clients[0];
	let products: number[] = [];
	if (clientId !== undefined) {
		const { docs } = await req.payload.find({
			collection: "availabilityRules",
			where: {
				and: [
					{ client: { equals: clientId } },
					{ source: { equals: "internal" } },
					{ status: { equals: "active" } },
					{ mode: { in: ["allowAll", "block"] } },
				],
			},
			pagination: false,
			depth: 0,
			select: { product: true, mode: true },
			req,
		});
		const blocked = new Set(
			docs.filter((doc) => doc.mode === "block").map((doc) => doc.product),
		);
		products = [
			...new Set(
				docs
					.filter((doc) => doc.mode === "allowAll" && !blocked.has(doc.product))
					.map((doc) => doc.product as number),
			),
		];
	}
	req.context.entitledProducts = products;
	return products;
}

/**
 * Read access for a catalog collection. Internal users see everything.
 * Customers see only the products their client is entitled to (and their
 * options, values and SKUs), so a login does not reveal what other clients
 * sell. `path` is where the product ID lives on the collection.
 */
export const catalogRead =
	(path: string): Access =>
	async ({ req }) => {
		if (!req.user) return false;
		if (isInternal(req.user)) return true;
		const products = await getEntitledProducts(req);
		return products.length > 0 ? { [path]: { in: products } } : false;
	};

/**
 * Builds a `where` matching documents whose scope field points at one of the
 * given tenants. Returns `false` when the customer manages nothing.
 */
export const scopeWhere = (ids: TenantIds): Where | false => {
	const or: Where[] = [];
	if (ids.clients.length) or.push({ client: { in: ids.clients } });
	if (ids.organizations.length) {
		or.push({ organization: { in: ids.organizations } });
	}
	if (ids.locations.length) or.push({ location: { in: ids.locations } });
	return or.length > 0 ? { or } : false;
};

export const isScopeManageable = (
	tenancy: CustomerTenancy,
	scope: ScopeRef,
): boolean => {
	return tenancy.manageable[SCOPE_COLLECTION[scope.level]].includes(scope.id);
};
