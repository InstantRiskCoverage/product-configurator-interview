import {
	type CollectionSlug,
	createLocalReq,
	getPayload,
	type Payload,
	type PayloadRequest,
	ValidationError,
} from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { productsForSelectedLocation } from "@/collections/LocationProducts";
import {
	getLocationProductOptions,
	getLocationProducts,
	locationProductOptionsHandler,
	locationProductsHandler,
	parseId,
} from "@/endpoints/locationCatalog";
import config from "@/payload.config";

/**
 * Note: vitest loads `.env`, so these tests run against the configured database
 * (TODO: separate test database). Every record uses a run-unique handle/email
 * and is deleted in `afterAll`.
 */

type Status = "draft" | "active" | "archived";
type Restriction = { option: number; values: number[] };

let payload: Payload;
let req: PayloadRequest;

const run = `t${Date.now().toString(36)}`;
const h = (name: string) => `${run}-${name}`;

/** Created ids per collection, for cleanup in reverse dependency order. */
const created: Partial<Record<CollectionSlug, number[]>> = {};
const track = <T extends { id: number }>(slug: CollectionSlug, doc: T): T => {
	created[slug] = [...(created[slug] ?? []), doc.id];
	return doc;
};

const ids = {} as {
	// catalog
	productP: number;
	productQ: number;
	productArchived: number;
	productDraft: number;
	optSize: number;
	optColour: number;
	optFit: number;
	optStyleArchived: number;
	optQ: number;
	sizeS: number;
	sizeM: number;
	sizeLArchived: number;
	colourRed: number;
	colourBlack: number;
	fitSlimArchived: number;
	fitRegular: number;
	styleFlat: number;
	qValue: number;
	// organization side
	orgA: number;
	locA: number;
	locB: number;
	locC: number;
	locD: number;
	locE: number;
	locArchived: number;
	locInArchivedOrg: number;
	locInArchivedClient: number;
	// links
	linkAP: number;
};

const createProduct = async (name: string, status: Status = "active") =>
	track(
		"products",
		await payload.create({
			collection: "products",
			data: { handle: h(name), title: name, status, attributes: {} },
		}),
	).id;

const createOption = async (
	product: number,
	name: string,
	status: Status = "active",
) =>
	track(
		"productOptions",
		await payload.create({
			collection: "productOptions",
			data: { handle: h(name), title: name, status, product },
		}),
	).id;

const createValue = async (
	productOption: number,
	name: string,
	status: Status = "active",
) =>
	track(
		"productOptionValues",
		await payload.create({
			collection: "productOptionValues",
			data: { handle: h(name), title: name, status, productOption },
		}),
	).id;

const createClient = async (name: string, status: Status = "active") =>
	track(
		"clients",
		await payload.create({
			collection: "clients",
			data: {
				handle: h(name),
				title: name,
				status,
				legal_name: `${name} Inc.`,
				legal_address: "1 Test St",
			},
		}),
	).id;

const createOrganization = async (
	client: number,
	name: string,
	status: Status = "active",
) =>
	track(
		"organizations",
		await payload.create({
			collection: "organizations",
			data: { handle: h(name), title: name, status, client },
		}),
	).id;

const createLocation = async (
	organization: number,
	name: string,
	status: Status = "active",
) =>
	track(
		"locations",
		await payload.create({
			collection: "locations",
			data: { title: h(name), status, organization, address: "1 Test St" },
		}),
	).id;

const createLink = async (
	location: number,
	product: number,
	optionRestrictions: Restriction[] = [],
	status: Status = "active",
) =>
	track(
		"locationProducts",
		await payload.create({
			collection: "locationProducts",
			data: { location, product, optionRestrictions, status },
		}),
	).id;

/** Creates a link expected to fail; resolves to the ValidationError field paths. */
const rejectedPaths = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		(doc) => {
			// Track unexpected successes so they are still cleaned up.
			if (doc && typeof doc === "object" && "id" in doc) {
				track("locationProducts", doc as { id: number });
			}
			return undefined;
		},
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ValidationError);
	return (error as ValidationError).data.errors.map((e) => e.path);
};

const tryCreateLink = (
	location: number,
	product: number,
	optionRestrictions: Restriction[] = [],
) =>
	rejectedPaths(
		payload.create({
			collection: "locationProducts",
			data: { location, product, optionRestrictions, status: "active" },
		}),
	);

const requestWith = async (
	routeParams: Record<string, string>,
	user: PayloadRequest["user"] = req.user,
) => {
	const r = await createLocalReq({}, payload);
	r.user = user;
	r.routeParams = routeParams;
	return r;
};

const archiveProduct = (id: number) =>
	payload.update({ collection: "products", id, data: { status: "archived" } });

const catalogItem = (id: number, name: string) => ({
	id,
	handle: h(name),
	title: name,
});

beforeAll(async () => {
	payload = await getPayload({ config: await config });

	const user = track(
		"users",
		await payload.create({
			collection: "users",
			data: { email: `${run}@example.test`, password: `${run}-pw` },
		}),
	);
	req = await createLocalReq(
		{ user: { ...user, collection: "users" } },
		payload,
	);

	// Catalog
	ids.productP = await createProduct("product-p");
	ids.optSize = await createOption(ids.productP, "size");
	ids.optColour = await createOption(ids.productP, "colour");
	ids.optFit = await createOption(ids.productP, "fit");
	ids.optStyleArchived = await createOption(ids.productP, "style", "archived");
	ids.sizeS = await createValue(ids.optSize, "size-s");
	ids.sizeM = await createValue(ids.optSize, "size-m");
	ids.sizeLArchived = await createValue(ids.optSize, "size-l", "archived");
	ids.colourRed = await createValue(ids.optColour, "colour-red");
	ids.colourBlack = await createValue(ids.optColour, "colour-black");
	ids.fitSlimArchived = await createValue(ids.optFit, "fit-slim", "archived");
	ids.fitRegular = await createValue(ids.optFit, "fit-regular");
	ids.styleFlat = await createValue(ids.optStyleArchived, "style-flat");

	ids.productQ = await createProduct("product-q");
	ids.optQ = await createOption(ids.productQ, "q-opt");
	ids.qValue = await createValue(ids.optQ, "q-val");

	// Created active so it can be linked, archived after linking (see below).
	ids.productArchived = await createProduct("product-x");
	ids.productDraft = await createProduct("product-draft", "draft");

	// Organization side
	const client = await createClient("client");
	const archivedClient = await createClient("client-x", "archived");
	ids.orgA = await createOrganization(client, "org-a");
	const archivedOrg = await createOrganization(client, "org-x", "archived");
	const orgUnderArchivedClient = await createOrganization(
		archivedClient,
		"org-under-x",
	);

	ids.locA = await createLocation(ids.orgA, "loc-a");
	ids.locB = await createLocation(ids.orgA, "loc-b");
	ids.locC = await createLocation(ids.orgA, "loc-c");
	ids.locD = await createLocation(ids.orgA, "loc-d");
	ids.locE = await createLocation(ids.orgA, "loc-e");
	ids.locArchived = await createLocation(ids.orgA, "loc-x", "archived");
	ids.locInArchivedOrg = await createLocation(archivedOrg, "loc-in-org-x");
	ids.locInArchivedClient = await createLocation(
		orgUnderArchivedClient,
		"loc-in-client-x",
	);

	// locA: P with Size → [S, L(archived)], Fit → [Slim(archived)],
	// Colour unrestricted, Style option archived.
	ids.linkAP = await createLink(ids.locA, ids.productP, [
		{ option: ids.optSize, values: [ids.sizeS, ids.sizeLArchived] },
		{ option: ids.optFit, values: [ids.fitSlimArchived] },
	]);
	await createLink(ids.locA, ids.productQ, [], "archived");
	await createLink(ids.locA, ids.productArchived);
	await archiveProduct(ids.productArchived);
	// locB: no links. locC / locD / locE: used by validation tests.
});

afterAll(async () => {
	const order: CollectionSlug[] = [
		"locationProducts",
		"locations",
		"organizations",
		"clients",
		"productOptionValues",
		"productOptions",
		"products",
		"users",
	];
	for (const collection of order) {
		const docIds = created[collection];
		if (!docIds?.length) continue;
		await payload.delete({ collection, where: { id: { in: docIds } } });
	}
});

describe("locationProducts validation", () => {
	it("rejects linking a non-active product", async () => {
		expect(await tryCreateLink(ids.locC, ids.productArchived)).toContain(
			"product",
		);
		expect(await tryCreateLink(ids.locC, ids.productDraft)).toContain(
			"product",
		);
	});

	it("rejects a duplicate (location, product) pair", async () => {
		expect(await tryCreateLink(ids.locA, ids.productP)).toContain("product");
	});

	it("rejects an option from another product", async () => {
		const paths = await tryCreateLink(ids.locC, ids.productP, [
			{ option: ids.optQ, values: [ids.qValue] },
		]);
		expect(paths).toContain("optionRestrictions.0.option");
	});

	it("rejects a value from a different option of the same product", async () => {
		const paths = await tryCreateLink(ids.locC, ids.productP, [
			{ option: ids.optSize, values: [ids.colourRed] },
		]);
		expect(paths).toContain("optionRestrictions.0.values");
	});

	it("rejects a restriction row without values", async () => {
		const paths = await tryCreateLink(ids.locC, ids.productP, [
			{ option: ids.optSize, values: [] },
		]);
		expect(paths).toContain("optionRestrictions.0.values");
	});

	it("rejects the same option restricted twice", async () => {
		const paths = await tryCreateLink(ids.locC, ids.productP, [
			{ option: ids.optSize, values: [ids.sizeS] },
			{ option: ids.optSize, values: [ids.sizeM] },
		]);
		expect(paths).toContain("optionRestrictions.1.option");
	});

	it("rejects changing only the location to one already offering the product", async () => {
		const linkId = await createLink(ids.locC, ids.productP);
		const paths = await rejectedPaths(
			payload.update({
				collection: "locationProducts",
				id: linkId,
				data: { location: ids.locA },
			}),
		);
		expect(paths).toContain("product");
	});

	it("rejects changing the product to a non-active one", async () => {
		const linkId = await createLink(ids.locD, ids.productQ);
		const paths = await rejectedPaths(
			payload.update({
				collection: "locationProducts",
				id: linkId,
				data: { product: ids.productDraft },
			}),
		);
		expect(paths).toContain("product");
	});

	it("allows editing a link whose product was archived later", async () => {
		const productZ = await createProduct("product-z");
		const linkId = await createLink(ids.locD, productZ);
		await archiveProduct(productZ);

		// The admin form re-submits every field, including the unchanged product.
		const updated = await payload.update({
			collection: "locationProducts",
			id: linkId,
			data: { location: ids.locD, product: productZ, status: "archived" },
		});
		expect(updated.status).toBe("archived");
	});

	it("re-validates restrictions when only the product changes", async () => {
		const linkId = await createLink(ids.locE, ids.productQ, [
			{ option: ids.optQ, values: [ids.qValue] },
		]);
		const paths = await rejectedPaths(
			payload.update({
				collection: "locationProducts",
				id: linkId,
				data: { product: ids.productP },
			}),
		);
		expect(paths).toContain("optionRestrictions.0.option");
	});
});

describe("locationProducts title", () => {
	it('generates a "Location — Product" title', async () => {
		const link = await payload.findByID({
			collection: "locationProducts",
			id: ids.linkAP,
			depth: 0,
		});
		expect(link.title).toBe(`${h("loc-a")} — product-p`);
	});

	it("refreshes the title when the link is saved again", async () => {
		const productT = await createProduct("product-t");
		const linkId = await createLink(ids.locD, productT);
		await payload.update({
			collection: "products",
			id: productT,
			data: { title: "product-t-renamed" },
		});
		const updated = await payload.update({
			collection: "locationProducts",
			id: linkId,
			data: { status: "draft" },
		});
		expect(updated.title).toBe(`${h("loc-d")} — product-t-renamed`);
	});
});

describe("product dropdown filter", () => {
	const selectableProducts = async (location?: number, id?: number) => {
		const where = await productsForSelectedLocation({
			data: { location },
			id: id as number,
			req,
		});
		if (where === false) return false;
		const { docs } = await payload.find({
			collection: "products",
			where,
			depth: 0,
			pagination: false,
			sort: "id",
		});
		return docs.map((doc) => doc.id);
	};

	it("shows nothing until a location is selected", async () => {
		expect(await selectableProducts(undefined)).toBe(false);
	});

	// The database may hold other (non-test) products, so assertions are limited
	// to the products created by this test file.
	it("lists active products only for an unlinked location", async () => {
		const selectable = await selectableProducts(ids.locB);
		expect(selectable).toEqual(
			expect.arrayContaining([ids.productP, ids.productQ]),
		);
		expect(selectable).not.toContain(ids.productArchived);
		expect(selectable).not.toContain(ids.productDraft);
	});

	it("excludes linked products but keeps the current one when editing", async () => {
		// locA has P, Q and X linked.
		const creating = await selectableProducts(ids.locA);
		expect(creating).not.toContain(ids.productP);
		expect(creating).not.toContain(ids.productQ);

		// Editing the P link keeps P selectable; Q stays excluded.
		const editing = await selectableProducts(ids.locA, ids.linkAP);
		expect(editing).toContain(ids.productP);
		expect(editing).not.toContain(ids.productQ);
	});
});

describe("getLocationProducts", () => {
	it("returns only active products with active links", async () => {
		expect(await getLocationProducts(req, ids.locA)).toEqual({
			location: { id: ids.locA, title: h("loc-a") },
			products: [catalogItem(ids.productP, "product-p")],
		});
	});

	it("returns an empty list for a location without links", async () => {
		expect((await getLocationProducts(req, ids.locB))?.products).toEqual([]);
	});

	it("returns null for an inactive or missing location", async () => {
		expect(await getLocationProducts(req, ids.locArchived)).toBeNull();
		expect(await getLocationProducts(req, 999_999_999)).toBeNull();
	});

	it("returns null when the organization or client is not active", async () => {
		expect(await getLocationProducts(req, ids.locInArchivedOrg)).toBeNull();
		expect(await getLocationProducts(req, ids.locInArchivedClient)).toBeNull();
	});
});

describe("getLocationProductOptions", () => {
	it("applies restriction rows and active status", async () => {
		const result = await getLocationProductOptions(req, ids.locA, ids.productP);
		expect(result).toEqual({
			location: { id: ids.locA, title: h("loc-a") },
			product: catalogItem(ids.productP, "product-p"),
			options: [
				// Restricted to S and L; L is archived → only S.
				{
					...catalogItem(ids.optSize, "size"),
					values: [catalogItem(ids.sizeS, "size-s")],
				},
				// No restriction row → all active values.
				{
					...catalogItem(ids.optColour, "colour"),
					values: [
						catalogItem(ids.colourRed, "colour-red"),
						catalogItem(ids.colourBlack, "colour-black"),
					],
				},
				// Restricted to Slim only, which is archived → empty, not omitted.
				{ ...catalogItem(ids.optFit, "fit"), values: [] },
				// Style option is archived → omitted.
			],
		});
	});

	it("returns null when the product is not actively offered at the location", async () => {
		const cases: [number, number][] = [
			[ids.locA, ids.productQ], // archived link
			[ids.locA, ids.productArchived], // archived product
			[ids.locB, ids.productP], // no link
			[ids.locArchived, ids.productP], // inactive location
			[ids.locInArchivedOrg, ids.productP], // archived organization
			[ids.locInArchivedClient, ids.productP], // archived client
		];
		for (const [location, product] of cases) {
			expect(
				await getLocationProductOptions(req, location, product),
			).toBeNull();
		}
	});
});

describe("handlers", () => {
	it("returns 401 without a user", async () => {
		const products = await locationProductsHandler(
			await requestWith({ locationId: String(ids.locA) }, null),
		);
		const options = await locationProductOptionsHandler(
			await requestWith(
				{ locationId: String(ids.locA), productId: String(ids.productP) },
				null,
			),
		);
		expect(products.status).toBe(401);
		expect(options.status).toBe(401);
	});

	it("returns 400 for invalid ids", async () => {
		for (const bad of ["abc", "0", "-1", "1.5", "01"]) {
			const res = await locationProductsHandler(
				await requestWith({ locationId: bad }),
			);
			expect(res.status).toBe(400);
		}
		const res = await locationProductOptionsHandler(
			await requestWith({ locationId: String(ids.locA), productId: "x" }),
		);
		expect(res.status).toBe(400);
	});

	it("returns 404 when not found", async () => {
		const products = await locationProductsHandler(
			await requestWith({ locationId: String(ids.locInArchivedClient) }),
		);
		const options = await locationProductOptionsHandler(
			await requestWith({
				locationId: String(ids.locB),
				productId: String(ids.productP),
			}),
		);
		expect(products.status).toBe(404);
		expect(options.status).toBe(404);
	});

	it("returns 200 with the response body", async () => {
		const res = await locationProductsHandler(
			await requestWith({ locationId: String(ids.locA) }),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(await getLocationProducts(req, ids.locA));
	});
});

describe("parseId", () => {
	it("accepts positive integers only", () => {
		expect(parseId("42")).toBe(42);
		for (const bad of [
			"",
			"0",
			"-1",
			"1.5",
			"01",
			"1e3",
			"abc",
			undefined,
			7,
		]) {
			expect(parseId(bad)).toBeNull();
		}
	});
});
