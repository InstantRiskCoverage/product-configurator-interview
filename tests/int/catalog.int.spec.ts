import { getPayload, type Payload } from "payload";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	type CatalogResponse,
	resolveCatalog,
} from "../../src/catalog/resolveCatalog";
import { catalogEndpoint } from "../../src/endpoints/catalog";
import config from "../../src/payload.config";

let payload: Payload;
let counter = 0;

type World = Awaited<ReturnType<typeof buildWorld>>;
let w: World;

async function buildWorld() {
	const tag = `t${Date.now().toString(36)}${counter++}`;
	const create = async <T extends { id: number }>(
		collection: string,
		data: Record<string, unknown>,
	): Promise<T> =>
		(await payload.create({
			collection: collection as "clients",
			data: data as never,
		})) as unknown as T;

	const clientA = await create("clients", {
		handle: `${tag}-a`,
		title: "Client A",
		legal_name: "A Inc",
		legal_address: "1 A St",
	});
	const clientB = await create("clients", {
		handle: `${tag}-b`,
		title: "Client B",
		legal_name: "B Inc",
		legal_address: "1 B St",
	});
	const orgA1 = await create("organizations", {
		handle: `${tag}-a1`,
		title: "A1",
		client: clientA.id,
	});
	const orgA2 = await create("organizations", {
		handle: `${tag}-a2`,
		title: "A2",
		client: clientA.id,
	});
	const orgB1 = await create("organizations", {
		handle: `${tag}-b1`,
		title: "B1",
		client: clientB.id,
	});
	const location = (title: string, organization: number) =>
		create<{ id: number }>("locations", {
			title,
			organization,
			address: `${title} address`,
		});
	const locA1a = await location("A1a", orgA1.id);
	const locA1b = await location("A1b", orgA1.id);
	const locA2a = await location("A2a", orgA2.id);
	const locB1a = await location("B1a", orgB1.id);

	const product = await create("products", {
		handle: `${tag}-shirt`,
		title: "Shirt",
	});
	const other = await create("products", {
		handle: `${tag}-mug`,
		title: "Mug",
	});
	const optColour = await create("productOptions", {
		handle: `${tag}-colour`,
		title: "Colour",
		product: product.id,
	});
	const optSize = await create("productOptions", {
		handle: `${tag}-size`,
		title: "Size",
		product: product.id,
	});
	const optMug = await create("productOptions", {
		handle: `${tag}-mugopt`,
		title: "Finish",
		product: other.id,
	});
	const value = (handle: string, productOption: number) =>
		create<{ id: number; handle: string }>("productOptionValues", {
			handle: `${tag}-${handle}`,
			title: handle,
			productOption,
		});
	const red = await value("red", optColour.id);
	const black = await value("black", optColour.id);
	const small = await value("s", optSize.id);
	const medium = await value("m", optSize.id);
	const matte = await value("matte", optMug.id);

	const sku = (productId: number, values: number[]) =>
		create<{ id: number }>("skus", {
			product: productId,
			productOptionValues: values,
		});
	const redS = await sku(product.id, [red.id, small.id]);
	const redM = await sku(product.id, [red.id, medium.id]);
	const blackS = await sku(product.id, [black.id, small.id]);
	const blackM = await sku(product.id, [black.id, medium.id]);
	const mugSku = await sku(other.id, [matte.id]);

	return {
		tag,
		create,
		sku,
		clientA,
		clientB,
		orgA1,
		orgA2,
		orgB1,
		locA1a,
		locA1b,
		locA2a,
		locB1a,
		product,
		other,
		optColour,
		red,
		black,
		small,
		medium,
		redS,
		redM,
		blackS,
		blackM,
		mugSku,
	};
}

const catalog = (data: Record<string, unknown>) =>
	payload.create({
		collection: "clientCatalogs",
		data: { status: "active", ...data } as never,
	});

const skuIdsOf = (response: CatalogResponse | null, handleSuffix: string) =>
	response?.products
		.find((p) => p.handle.endsWith(handleSuffix))
		?.skus.map((s) => s.id)
		.sort((a, b) => a - b) ?? [];

const sorted = (...ids: number[]) => [...ids].sort((a, b) => a - b);

describe("client catalog resolver", () => {
	beforeAll(async () => {
		const payloadConfig = await config;
		payload = await getPayload({ config: payloadConfig });
	});

	beforeEach(async () => {
		w = await buildWorld();
	});

	describe("all SKUs", () => {
		it("offers every SKU at every location of an organization (1)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			const expected = sorted(w.redS.id, w.redM.id, w.blackS.id, w.blackM.id);
			for (const id of [w.locA1a.id, w.locA1b.id]) {
				const res = await resolveCatalog(payload, "location", id);
				expect(skuIdsOf(res, "-shirt")).toEqual(expected);
			}
		});

		it("offers every SKU at several organizations (2)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [
					{ organization: w.orgA1.id },
					{ organization: w.orgA2.id },
				],
			});
			for (const id of [w.locA1a.id, w.locA2a.id]) {
				const res = await resolveCatalog(payload, "location", id);
				expect(skuIdsOf(res, "-shirt")).toHaveLength(4);
			}
		});

		it("limits the rule to the chosen locations only (3)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id, locations: [w.locA1a.id] }],
			});
			const inside = await resolveCatalog(payload, "location", w.locA1a.id);
			const outside = await resolveCatalog(payload, "location", w.locA1b.id);
			expect(skuIdsOf(inside, "-shirt")).toHaveLength(4);
			expect(outside?.products).toEqual([]);
		});

		it("includes a SKU added later (4)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			const added = await w.sku(w.product.id, [w.red.id, w.medium.id]);
			const res = await resolveCatalog(payload, "location", w.locA1a.id);
			expect(skuIdsOf(res, "-shirt")).toContain(added.id);
		});
	});

	describe("SKU subsets", () => {
		it("limits SKUs for every location of an organization (5)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [
					{ organization: w.orgA1.id, skus: [w.redS.id, w.redM.id] },
				],
			});
			const res = await resolveCatalog(payload, "location", w.locA1b.id);
			expect(skuIdsOf(res, "-shirt")).toEqual(sorted(w.redS.id, w.redM.id));
		});

		it("combines locations and SKUs in one rule (6)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [
					{
						organization: w.orgA1.id,
						locations: [w.locA1a.id],
						skus: [w.blackS.id],
					},
				],
			});
			const inside = await resolveCatalog(payload, "location", w.locA1a.id);
			const outside = await resolveCatalog(payload, "location", w.locA1b.id);
			expect(skuIdsOf(inside, "-shirt")).toEqual([w.blackS.id]);
			expect(outside?.products).toEqual([]);
		});

		it("inherits the client-wide SKU limit (7)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				skus: [w.redS.id, w.blackS.id],
				organizations: [
					{ organization: w.orgA1.id },
					{ organization: w.orgA2.id },
				],
			});
			for (const id of [w.locA1a.id, w.locA2a.id]) {
				const res = await resolveCatalog(payload, "location", id);
				expect(skuIdsOf(res, "-shirt")).toEqual(sorted(w.redS.id, w.blackS.id));
			}
		});

		it("narrows further within the client-wide limit (8)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				skus: [w.redS.id, w.redM.id, w.blackS.id],
				organizations: [
					{ organization: w.orgA1.id, skus: [w.redS.id] },
					{ organization: w.orgA2.id },
				],
			});
			const a1 = await resolveCatalog(payload, "location", w.locA1a.id);
			const a2 = await resolveCatalog(payload, "location", w.locA2a.id);
			expect(skuIdsOf(a1, "-shirt")).toEqual([w.redS.id]);
			expect(skuIdsOf(a2, "-shirt")).toEqual(
				sorted(w.redS.id, w.redM.id, w.blackS.id),
			);
		});
	});

	describe("the matrix", () => {
		beforeEach(async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [
					{ organization: w.orgA1.id, skus: [w.redS.id, w.redM.id] },
					{
						organization: w.orgA2.id,
						locations: [w.locA2a.id],
						skus: [w.blackS.id],
					},
				],
			});
		});

		it("gives each organization its own SKU set (9, 10, 14)", async () => {
			const a1 = await resolveCatalog(payload, "location", w.locA1a.id);
			const a2 = await resolveCatalog(payload, "location", w.locA2a.id);
			expect(skuIdsOf(a1, "-shirt")).toEqual(sorted(w.redS.id, w.redM.id));
			expect(skuIdsOf(a2, "-shirt")).toEqual([w.blackS.id]);
		});

		it("breaks the client catalog down by organization", async () => {
			const res = await resolveCatalog(payload, "client", w.clientA.id);
			const entry = res?.products[0];
			expect(entry?.organizations).toHaveLength(2);
			const a1 = entry?.organizations?.find((o) => o.id === w.orgA1.id);
			const a2 = entry?.organizations?.find((o) => o.id === w.orgA2.id);
			expect(a1?.skuIds).toEqual(sorted(w.redS.id, w.redM.id));
			expect(a1?.locations.map((l) => l.id)).toEqual(
				sorted(w.locA1a.id, w.locA1b.id),
			);
			expect(a2?.skuIds).toEqual([w.blackS.id]);
			expect(a2?.locations.map((l) => l.id)).toEqual([w.locA2a.id]);
		});

		it("lists the locations and SKUs of an organization", async () => {
			const res = await resolveCatalog(payload, "organization", w.orgA2.id);
			const entry = res?.products[0];
			expect(entry?.skus.map((s) => s.id)).toEqual([w.blackS.id]);
			expect(entry?.locations?.map((l) => l.id)).toEqual([w.locA2a.id]);
		});

		it("only returns options and values used by the returned SKUs", async () => {
			const res = await resolveCatalog(payload, "location", w.locA2a.id);
			const options = res?.products[0].options ?? [];
			const colour = options.find((o) => o.title === "Colour");
			const size = options.find((o) => o.title === "Size");
			expect(colour?.values.map((v) => v.id)).toEqual([w.black.id]);
			expect(size?.values.map((v) => v.id)).toEqual([w.small.id]);
		});

		it("returns optionValues as handles", async () => {
			const res = await resolveCatalog(payload, "location", w.locA2a.id);
			expect(res?.products[0].skus[0].optionValues.sort()).toEqual(
				[w.black.handle, w.small.handle].sort(),
			);
		});
	});

	describe("clients and products", () => {
		it("offers one product to many clients with different SKUs (11, 13)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			await catalog({
				client: w.clientB.id,
				product: w.product.id,
				skus: [w.blackS.id],
				organizations: [{ organization: w.orgB1.id }],
			});
			const a = await resolveCatalog(payload, "location", w.locA1a.id);
			const b = await resolveCatalog(payload, "location", w.locB1a.id);
			expect(skuIdsOf(a, "-shirt")).toHaveLength(4);
			expect(skuIdsOf(b, "-shirt")).toEqual([w.blackS.id]);
		});

		it("offers many products to one client (12)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			await catalog({
				client: w.clientA.id,
				product: w.other.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			const res = await resolveCatalog(payload, "location", w.locA1a.id);
			expect(res?.products.map((p) => p.id)).toEqual(
				sorted(w.product.id, w.other.id),
			);
		});
	});

	describe("what is not available", () => {
		it("returns nothing for an organization outside every rule (15)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			const res = await resolveCatalog(payload, "location", w.locA2a.id);
			expect(res?.products).toEqual([]);
		});

		it("ignores a draft client catalog (16)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				status: "draft",
				organizations: [{ organization: w.orgA1.id }],
			});
			const res = await resolveCatalog(payload, "location", w.locA1a.id);
			expect(res?.products).toEqual([]);
		});

		it("ignores an archived product (16)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			await payload.update({
				collection: "products",
				id: w.product.id,
				data: { status: "archived" },
			});
			const res = await resolveCatalog(payload, "location", w.locA1a.id);
			expect(res?.products).toEqual([]);
		});

		it("drops SKUs whose option value is not active (16)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			await payload.update({
				collection: "productOptionValues",
				id: w.black.id,
				data: { status: "archived" },
			});
			const res = await resolveCatalog(payload, "location", w.locA1a.id);
			expect(skuIdsOf(res, "-shirt")).toEqual(sorted(w.redS.id, w.redM.id));
		});

		it("returns an empty catalog for an inactive organization or location (16)", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			await payload.update({
				collection: "locations",
				id: w.locA1b.id,
				data: { status: "archived" },
			});
			const inactiveLocation = await resolveCatalog(
				payload,
				"location",
				w.locA1b.id,
			);
			expect(inactiveLocation?.products).toEqual([]);

			await payload.update({
				collection: "organizations",
				id: w.orgA1.id,
				data: { status: "draft" },
			});
			const inactiveOrg = await resolveCatalog(
				payload,
				"organization",
				w.orgA1.id,
			);
			expect(inactiveOrg?.products).toEqual([]);
		});

		it("returns null for unknown ids", async () => {
			expect(await resolveCatalog(payload, "location", 999999)).toBeNull();
			expect(await resolveCatalog(payload, "organization", 999999)).toBeNull();
			expect(await resolveCatalog(payload, "client", 999999)).toBeNull();
		});
	});

	describe("rejected on save", () => {
		it("rejects an organization of another client (17)", async () => {
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					organizations: [{ organization: w.orgB1.id }],
				}),
			).rejects.toThrow(/organizations\.0\.organization/);
		});

		it("rejects two all-locations rules for the same organization (18)", async () => {
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					organizations: [
						{ organization: w.orgA1.id },
						{ organization: w.orgA1.id },
					],
				}),
			).rejects.toThrow(/organizations\.1\.organization/);
		});

		it("rejects a location of another organization (19)", async () => {
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					organizations: [
						{ organization: w.orgA1.id, locations: [w.locA2a.id] },
					],
				}),
			).rejects.toThrow(/organizations\.0\.locations/);
		});

		it("rejects a SKU of another product (20)", async () => {
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					organizations: [{ organization: w.orgA1.id, skus: [w.mugSku.id] }],
				}),
			).rejects.toThrow(/organizations\.0\.skus/);
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					skus: [w.mugSku.id],
					organizations: [{ organization: w.orgA1.id }],
				}),
			).rejects.toThrow(/skus/);
		});

		it("rejects a rule SKU outside the client-wide limit (21)", async () => {
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					skus: [w.redS.id],
					organizations: [{ organization: w.orgA1.id, skus: [w.blackS.id] }],
				}),
			).rejects.toThrow(/organizations\.0\.skus/);
		});

		it("rejects a second row for the same client and product", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					organizations: [{ organization: w.orgA2.id }],
				}),
			).rejects.toThrow(/product/);
		});

		it("rejects a row without organizations", async () => {
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					organizations: [],
				}),
			).rejects.toThrow(/Organizations providing this product/);
		});

		it("builds a readable title", async () => {
			const doc = await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id }],
			});
			expect(doc.title).toBe("Client A - Shirt");
		});
	});

	describe("organization and location combinations", () => {
		const row = (locations?: number[] | null) =>
			catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [
					{
						organization: w.orgA1.id,
						...(locations === undefined ? {} : { locations }),
					},
				],
			});
		const hasProduct = async (locationId: number) =>
			(await resolveCatalog(payload, "location", locationId))?.products
				.length === 1;
		const orgLocations = async () =>
			(
				await resolveCatalog(payload, "organization", w.orgA1.id)
			)?.products[0]?.locations?.map((l) => l.id);

		it("organization 1 with location 1 only", async () => {
			await row([w.locA1a.id]);
			expect(await hasProduct(w.locA1a.id)).toBe(true);
			expect(await hasProduct(w.locA1b.id)).toBe(false);
			expect(await orgLocations()).toEqual([w.locA1a.id]);
		});

		it("organization 1 with location 2 only", async () => {
			await row([w.locA1b.id]);
			expect(await hasProduct(w.locA1a.id)).toBe(false);
			expect(await hasProduct(w.locA1b.id)).toBe(true);
			expect(await orgLocations()).toEqual([w.locA1b.id]);
		});

		it("organization 1 with location 1 and location 2 together", async () => {
			await row([w.locA1a.id, w.locA1b.id]);
			expect(await hasProduct(w.locA1a.id)).toBe(true);
			expect(await hasProduct(w.locA1b.id)).toBe(true);
			expect(await orgLocations()).toEqual(sorted(w.locA1a.id, w.locA1b.id));
		});

		it.each([
			["an empty list", [] as number[]],
			["null", null],
			["no locations field", undefined],
		])("organization 1 with %s covers every location", async (_name, value) => {
			await row(value);
			expect(await hasProduct(w.locA1a.id)).toBe(true);
			expect(await hasProduct(w.locA1b.id)).toBe(true);
			expect(await orgLocations()).toEqual(sorted(w.locA1a.id, w.locA1b.id));
		});

		it("empty locations also covers a location added later", async () => {
			await row([]);
			const added = await w.create<{ id: number }>("locations", {
				title: "A1c",
				organization: w.orgA1.id,
				address: "A1c address",
			});
			expect(await hasProduct(added.id)).toBe(true);
		});

		it("a listed location does not cover one added later", async () => {
			await row([w.locA1a.id]);
			const added = await w.create<{ id: number }>("locations", {
				title: "A1c",
				organization: w.orgA1.id,
				address: "A1c address",
			});
			expect(await hasProduct(added.id)).toBe(false);
		});

		it("never covers another organization's location", async () => {
			await row([]);
			expect(await hasProduct(w.locA2a.id)).toBe(false);
		});
	});

	describe("same organization in several rules", () => {
		const rows = (organizations: Array<Record<string, unknown>>) =>
			catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations,
			});
		const skusAt = async (locationId: number) =>
			skuIdsOf(await resolveCatalog(payload, "location", locationId), "-shirt");

		it("gives different locations of one organization different SKUs", async () => {
			await rows([
				{
					organization: w.orgA1.id,
					locations: [w.locA1a.id],
					skus: [w.redS.id, w.redM.id],
				},
				{
					organization: w.orgA1.id,
					locations: [w.locA1b.id],
					skus: [w.blackS.id],
				},
			]);
			expect(await skusAt(w.locA1a.id)).toEqual(sorted(w.redS.id, w.redM.id));
			expect(await skusAt(w.locA1b.id)).toEqual([w.blackS.id]);
		});

		it("rejects an all-locations rule followed by a specific location rule", async () => {
			await expect(
				rows([
					{ organization: w.orgA1.id, skus: [w.redS.id, w.redM.id] },
					{
						organization: w.orgA1.id,
						locations: [w.locA1b.id],
						skus: [w.blackS.id],
					},
				]),
			).rejects.toThrow(/organizations\.1\.locations/);
		});

		it("rejects a specific location rule followed by an all-locations rule", async () => {
			await expect(
				rows([
					{
						organization: w.orgA1.id,
						locations: [w.locA1b.id],
						skus: [w.blackS.id],
					},
					{ organization: w.orgA1.id, skus: [w.redS.id, w.redM.id] },
				]),
			).rejects.toThrow(/organizations\.1\.organization/);
		});

		it("accepts rules for separate locations that together cover the organization", async () => {
			await rows([
				{ organization: w.orgA1.id, locations: [w.locA1a.id] },
				{ organization: w.orgA1.id, locations: [w.locA1b.id] },
			]);
			expect(await skusAt(w.locA1a.id)).toHaveLength(4);
			expect(await skusAt(w.locA1b.id)).toHaveLength(4);
		});

		it("lists every location of the organization at organization scope", async () => {
			await rows([
				{ organization: w.orgA1.id, locations: [w.locA1a.id] },
				{ organization: w.orgA1.id, locations: [w.locA1b.id] },
			]);
			const res = await resolveCatalog(payload, "organization", w.orgA1.id);
			expect(res?.products[0].locations?.map((l) => l.id)).toEqual(
				sorted(w.locA1a.id, w.locA1b.id),
			);
		});

		it("lists each rule separately at client scope", async () => {
			await rows([
				{
					organization: w.orgA1.id,
					locations: [w.locA1a.id],
					skus: [w.redS.id],
				},
				{
					organization: w.orgA1.id,
					locations: [w.locA1b.id],
					skus: [w.blackS.id],
				},
			]);
			const res = await resolveCatalog(payload, "client", w.clientA.id);
			const entries = res?.products[0].organizations ?? [];
			expect(entries.map((e) => e.id)).toEqual([w.orgA1.id, w.orgA1.id]);
			expect(entries.map((e) => e.skuIds)).toEqual([
				[w.redS.id],
				[w.blackS.id],
			]);
			expect(entries.map((e) => e.locations.map((l) => l.id))).toEqual([
				[w.locA1a.id],
				[w.locA1b.id],
			]);
		});

		it("rejects the same location in two rules of one organization", async () => {
			await expect(
				rows([
					{ organization: w.orgA1.id, locations: [w.locA1a.id] },
					{
						organization: w.orgA1.id,
						locations: [w.locA1a.id, w.locA1b.id],
					},
				]),
			).rejects.toThrow(/organizations\.1\.locations/);
		});

		it("rejects two all-locations rules for one organization", async () => {
			await expect(
				rows([
					{ organization: w.orgA1.id, skus: [w.redS.id] },
					{ organization: w.orgA1.id, skus: [w.blackS.id] },
				]),
			).rejects.toThrow(/organizations\.1\.organization/);
		});

		it("rejects the same location twice inside one rule", async () => {
			await expect(
				rows([
					{
						organization: w.orgA1.id,
						locations: [w.locA1a.id, w.locA1a.id],
					},
				]),
			).rejects.toThrow(/organizations\.0\.locations/);
		});
	});

	describe("validation on update", () => {
		const base = () => ({
			client: w.clientA.id,
			product: w.product.id,
			skus: [w.redS.id, w.redM.id, w.blackS.id],
			organizations: [
				{ organization: w.orgA1.id, skus: [w.redS.id] },
				{ organization: w.orgA2.id, locations: [w.locA2a.id] },
			],
		});
		const update = (id: number, data: Record<string, unknown>) =>
			payload.update({
				collection: "clientCatalogs",
				id,
				data: data as never,
			});

		it("accepts a status-only update and keeps the title", async () => {
			const row = await catalog(base());
			const updated = await update(row.id, { status: "archived" });
			expect(updated.status).toBe("archived");
			expect(updated.title).toBe("Client A - Shirt");
		});

		it("does not flag the row itself as a duplicate", async () => {
			const row = await catalog(base());
			await expect(
				update(row.id, {
					organizations: [{ organization: w.orgA1.id }],
				}),
			).resolves.toBeDefined();
		});

		it("rejects moving the row to a client that does not own its organizations", async () => {
			const row = await catalog(base());
			await expect(update(row.id, { client: w.clientB.id })).rejects.toThrow(
				/organizations\.0\.organization/,
			);
		});

		it("rejects narrowing the client-wide SKUs below an existing rule", async () => {
			const row = await catalog(base());
			await expect(update(row.id, { skus: [w.blackS.id] })).rejects.toThrow(
				/organizations\.0\.skus/,
			);
		});

		it("rejects switching the product while rules keep the old product's SKUs", async () => {
			const row = await catalog(base());
			await expect(update(row.id, { product: w.other.id })).rejects.toThrow(
				/skus/,
			);
		});

		it("reports every problem in one error, not just the first", async () => {
			const error = await catalog({
				client: w.clientA.id,
				product: w.product.id,
				skus: [w.redS.id],
				organizations: [
					{ organization: w.orgB1.id },
					{ organization: w.orgA1.id, locations: [w.locA2a.id] },
					{ organization: w.orgA1.id, skus: [w.mugSku.id, w.blackS.id] },
				],
			}).then(
				() => null,
				(e: Error & { data?: { errors?: Array<{ path: string }> } }) => e,
			);
			const paths = (error?.data?.errors ?? []).map((e) => e.path).sort();
			expect(paths).toEqual(
				[
					"organizations.0.organization",
					"organizations.1.locations",
					"organizations.2.organization",
					"organizations.2.skus",
					"organizations.2.skus",
				].sort(),
			);
		});

		it("lets a rule use the full client-wide SKU set", async () => {
			await expect(
				catalog({
					client: w.clientA.id,
					product: w.product.id,
					skus: [w.redS.id, w.blackS.id],
					organizations: [
						{ organization: w.orgA1.id, skus: [w.redS.id, w.blackS.id] },
					],
				}),
			).resolves.toBeDefined();
		});
	});

	describe("catalog endpoints", () => {
		const call = (
			scope: "client" | "organization" | "location",
			id: string,
			user: object | null,
		) =>
			catalogEndpoint(scope).handler({
				user,
				routeParams: { id },
				payload,
			} as never);

		it("returns 401 without a user", async () => {
			const res = await call("location", String(w.locA1a.id), null);
			expect(res.status).toBe(401);
		});

		it("returns 404 for an unknown or malformed id", async () => {
			expect((await call("client", "999999", { id: 1 })).status).toBe(404);
			expect((await call("client", "abc", { id: 1 })).status).toBe(404);
		});

		it("returns the resolved catalog", async () => {
			await catalog({
				client: w.clientA.id,
				product: w.product.id,
				organizations: [{ organization: w.orgA1.id, skus: [w.redS.id] }],
			});
			const res = await call("location", String(w.locA1a.id), { id: 1 });
			expect(res.status).toBe(200);
			const body = (await res.json()) as CatalogResponse;
			expect(body.scope).toBe("location");
			expect(body.location?.id).toBe(w.locA1a.id);
			expect(body.organization?.id).toBe(w.orgA1.id);
			expect(body.client.id).toBe(w.clientA.id);
			expect(body.products).toHaveLength(1);
			expect(body.products[0].skus.map((s) => s.id)).toEqual([w.redS.id]);
		});
	});
});
