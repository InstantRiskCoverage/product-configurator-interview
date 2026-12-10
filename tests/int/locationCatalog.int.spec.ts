import { getPayload, handleEndpoints, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import config from "@/payload.config";

type Status = "draft" | "active" | "archived";

type CatalogOptionValue = {
	optionValueId: number;
	title: string;
	handle: string;
};
type CatalogOption = {
	optionId: number;
	title: string;
	handle: string;
	values: CatalogOptionValue[];
};
type CatalogSku = {
	skuId: number;
	optionValues: { optionId: number; optionValueId: number }[];
};
type CatalogProduct = {
	productId: number;
	title: string;
	handle: string;
	skus: CatalogSku[];
	options: CatalogOption[];
};
type CatalogResponse = {
	locationId: number;
	title: string;
	products: CatalogProduct[];
};

let payload: Payload;

const runTag = `loccat-${Date.now()}`;

let clientId: number;
let organizationId: number;
let locationId: number; // Location A (the one under test)
let otherLocationId: number; // Location B (isolation)
let emptyLocationId: number; // Location C (zero LocationSkus)

// Main product: exercises option/value derivation and status filtering.
let productId: number;
let sizeOptionId: number; // active
let colorOptionId: number; // draft
let finishOptionId: number; // archived
let smallValueId: number; // active, on skuSmallId
let mediumValueId: number; // active, on skuMediumId
let largeValueId: number; // active, but only on skuLargeId (locationSku draft)
let xlValueId: number; // archived value on an available sku
let redValueId: number; // active value under draft option
let matteValueId: number; // active value under archived option
let skuSmallId: number; // available at A
let skuMediumId: number; // available at A
let skuLargeId: number; // locationSku draft at A -> unavailable
let skuOnlyAtBId: number; // only assigned at B

// Other products
let productOnlyAtBId: number; // active product, sku only at B
let productDraftId: number; // draft product, active locationSku at A
let productArchivedLocationSkuId: number; // active product, archived locationSku at A
let productWithoutLocationSkuId: number;

const createdLocationSkuIds: number[] = [];
const createdSkuIds: number[] = [];
const createdOptionValueIds: number[] = [];
const createdOptionIds: number[] = [];
const createdProductIds: number[] = [];
const createdLocationIds: number[] = [];

const createProduct = async (suffix: string, status: Status = "active") => {
	const product = await payload.create({
		collection: "products",
		data: {
			title: `${runTag} ${suffix}`,
			status,
			handle: `${runTag}-${suffix}`,
			attributes: {},
		},
	});
	createdProductIds.push(product.id);
	return product.id;
};

const createOption = async (
	productId: number,
	suffix: string,
	status: Status = "active",
) => {
	const option = await payload.create({
		collection: "productOptions",
		data: {
			title: `${runTag} ${suffix}`,
			handle: `${runTag}-${suffix}`,
			status,
			product: productId,
		},
	});
	createdOptionIds.push(option.id);
	return option.id;
};

const createOptionValue = async (
	optionId: number,
	suffix: string,
	status: Status = "active",
) => {
	const optionValue = await payload.create({
		collection: "productOptionValues",
		data: {
			title: `${runTag} ${suffix}`,
			handle: `${runTag}-${suffix}`,
			status,
			productOption: optionId,
		},
	});
	createdOptionValueIds.push(optionValue.id);
	return optionValue.id;
};

const createSku = async (productId: number, optionValueIds: number[] = []) => {
	const sku = await payload.create({
		collection: "skus",
		data: { product: productId, productOptionValues: optionValueIds },
	});
	createdSkuIds.push(sku.id);
	return sku.id;
};

const createLocationSku = async (
	locationId: number,
	skuId: number,
	status: Status = "active",
) => {
	const locationSku = await payload.create({
		collection: "locationSkus",
		data: { location: locationId, sku: skuId, status },
	});
	createdLocationSkuIds.push(locationSku.id);
	return locationSku.id;
};

const createLocation = async (suffix: string) => {
	const location = await payload.create({
		collection: "locations",
		data: {
			title: `${runTag} location ${suffix}`,
			status: "active",
			organization: organizationId,
			address: `1 Location ${suffix} St`,
		},
	});
	createdLocationIds.push(location.id);
	return location.id;
};

// Calls the real Payload REST handler stack (no running server required).
const getCatalog = async (locationIdSegment: number | string) => {
	const payloadConfig = await config;
	const response = await handleEndpoints({
		config: payloadConfig,
		request: new Request(
			`http://localhost:3000/api/locations/${locationIdSegment}/catalog`,
			{ method: "GET" },
		),
	});
	const body = (await response.json()) as CatalogResponse;
	return { status: response.status, body };
};

const findProduct = (body: CatalogResponse, id: number) =>
	body.products.find((product) => product.productId === id);

describe("GET /api/locations/:locationId/catalog", () => {
	beforeAll(async () => {
		const payloadConfig = await config;
		payload = await getPayload({ config: payloadConfig });

		const client = await payload.create({
			collection: "clients",
			data: {
				title: `${runTag} client`,
				status: "active",
				handle: `${runTag}-client`,
				legal_name: "Test Client",
				legal_address: "1 Test Way",
			},
		});
		clientId = client.id;

		const organization = await payload.create({
			collection: "organizations",
			data: {
				title: `${runTag} org`,
				status: "active",
				handle: `${runTag}-org`,
				client: clientId,
			},
		});
		organizationId = organization.id;

		locationId = await createLocation("A");
		otherLocationId = await createLocation("B");
		emptyLocationId = await createLocation("C");

		// --- Main product with options / values ---
		productId = await createProduct("main");

		sizeOptionId = await createOption(productId, "size");
		colorOptionId = await createOption(productId, "color", "draft");
		finishOptionId = await createOption(productId, "finish", "archived");

		smallValueId = await createOptionValue(sizeOptionId, "small");
		mediumValueId = await createOptionValue(sizeOptionId, "medium");
		largeValueId = await createOptionValue(sizeOptionId, "large");
		xlValueId = await createOptionValue(sizeOptionId, "xl", "archived");
		redValueId = await createOptionValue(colorOptionId, "red");
		matteValueId = await createOptionValue(finishOptionId, "matte");

		skuSmallId = await createSku(productId, [smallValueId]);
		// Carries inactive values too: archived value, value under a draft
		// option, and value under an archived option. None may be surfaced.
		skuMediumId = await createSku(productId, [
			mediumValueId,
			xlValueId,
			redValueId,
			matteValueId,
		]);
		skuLargeId = await createSku(productId, [largeValueId]);
		skuOnlyAtBId = await createSku(productId, [smallValueId, mediumValueId]);

		await createLocationSku(locationId, skuSmallId);
		await createLocationSku(locationId, skuMediumId);
		await createLocationSku(locationId, skuLargeId, "draft");
		await createLocationSku(otherLocationId, skuOnlyAtBId);

		// --- Other products ---
		productOnlyAtBId = await createProduct("only-at-b");
		const onlyAtBSkuId = await createSku(productOnlyAtBId);
		await createLocationSku(otherLocationId, onlyAtBSkuId);

		productDraftId = await createProduct("draft-product", "draft");
		const draftProductSkuId = await createSku(productDraftId);
		await createLocationSku(locationId, draftProductSkuId);

		productArchivedLocationSkuId = await createProduct("archived-locsku");
		const archivedLocationSkuSkuId = await createSku(
			productArchivedLocationSkuId,
		);
		await createLocationSku(locationId, archivedLocationSkuSkuId, "archived");

		productWithoutLocationSkuId = await createProduct("no-locsku");
		await createSku(productWithoutLocationSkuId);
	});

	afterAll(async () => {
		const cleanup = async (
			collection:
				| "locationSkus"
				| "skus"
				| "productOptionValues"
				| "productOptions"
				| "products"
				| "locations",
			ids: number[],
		) => {
			for (const recordId of ids) {
				await payload.delete({ collection, id: recordId }).catch(() => {
					return undefined;
				});
			}
		};
		await cleanup("locationSkus", createdLocationSkuIds);
		await cleanup("skus", createdSkuIds);
		await cleanup("productOptionValues", createdOptionValueIds);
		await cleanup("productOptions", createdOptionIds);
		await cleanup("products", createdProductIds);
		await cleanup("locations", createdLocationIds);
		await payload
			.delete({ collection: "organizations", id: organizationId })
			.catch(() => undefined);
		await payload
			.delete({ collection: "clients", id: clientId })
			.catch(() => undefined);
	});

	describe("Happy Path", () => {
		it("returns location metadata, available skus, and derived options scoped to the locationId", async () => {
			const { status, body } = await getCatalog(locationId);

			expect(status).toBe(200);
			expect(body.locationId).toBe(locationId);
			expect(body.title).toBe(`${runTag} location A`);

			const product = findProduct(body, productId);
			expect(product).toBeDefined();
			expect(product?.title).toBe(`${runTag} main`);
			expect(product?.handle).toBe(`${runTag}-main`);

			// Only the skus assigned (active) at location A.
			expect(product?.skus.map((sku) => sku.skuId).sort()).toEqual(
				[skuSmallId, skuMediumId].sort(),
			);

			const smallSku = product?.skus.find((sku) => sku.skuId === skuSmallId);
			expect(smallSku?.optionValues).toEqual([
				{ optionId: sizeOptionId, optionValueId: smallValueId },
			]);

			// Options derived only from available skus: size -> small, medium.
			expect(product?.options).toHaveLength(1);
			const sizeOption = product?.options[0];
			expect(sizeOption?.optionId).toBe(sizeOptionId);
			expect(sizeOption?.title).toBe(`${runTag} size`);
			expect(sizeOption?.handle).toBe(`${runTag}-size`);
			expect(sizeOption?.values.map((value) => value.optionValueId).sort()).toEqual(
				[smallValueId, mediumValueId].sort(),
			);
		});

		it("does not leak products or skus from another location", async () => {
			const { body: bodyA } = await getCatalog(locationId);
			const { status, body: bodyB } = await getCatalog(otherLocationId);

			expect(status).toBe(200);
			expect(bodyB.locationId).toBe(otherLocationId);

			// Location A must not contain location B's product or sku.
			expect(findProduct(bodyA, productOnlyAtBId)).toBeUndefined();
			const skuIdsInA = bodyA.products.flatMap((product) =>
				product.skus.map((sku) => sku.skuId),
			);
			expect(skuIdsInA).not.toContain(skuOnlyAtBId);

			// Location B contains only its own assignments.
			expect(findProduct(bodyB, productOnlyAtBId)).toBeDefined();
			const mainInB = findProduct(bodyB, productId);
			expect(mainInB?.skus.map((sku) => sku.skuId)).toEqual([skuOnlyAtBId]);
		});
	});

	describe("Sad Path", () => {
		it("returns 404 when the locationId does not exist", async () => {
			const { status } = await getCatalog(999_999_999);
			expect(status).toBe(404);
		});

		it("returns 400 when the locationId is malformed", async () => {
			const { status } = await getCatalog("not-a-number");
			expect(status).toBe(400);
		});
	});

	describe("Edge Cases", () => {
		it("omits draft and archived locationSkus, products, options, and option values", async () => {
			const { status, body } = await getCatalog(locationId);
			expect(status).toBe(200);

			// Draft product (even with an active locationSku) is omitted.
			expect(findProduct(body, productDraftId)).toBeUndefined();

			// Archived locationSku makes its product unavailable.
			expect(findProduct(body, productArchivedLocationSkuId)).toBeUndefined();

			// Draft locationSku: sku omitted from the main product.
			const product = findProduct(body, productId);
			expect(product?.skus.map((sku) => sku.skuId)).not.toContain(skuLargeId);

			const optionIds = product?.options.map((option) => option.optionId);
			// Draft and archived options omitted entirely.
			expect(optionIds).not.toContain(colorOptionId);
			expect(optionIds).not.toContain(finishOptionId);

			const valueIds = product?.options.flatMap((option) =>
				option.values.map((value) => value.optionValueId),
			);
			// Archived value, value under a draft option, and value under an
			// archived option are omitted even though they sit on an available sku.
			expect(valueIds).not.toContain(xlValueId);
			expect(valueIds).not.toContain(redValueId);
			expect(valueIds).not.toContain(matteValueId);

			// The resolved sku.optionValues also omit the inactive entries.
			const mediumSku = product?.skus.find((sku) => sku.skuId === skuMediumId);
			expect(mediumSku?.optionValues).toEqual([
				{ optionId: sizeOptionId, optionValueId: mediumValueId },
			]);
		});

		it("omits a product completely if none of its skus are active at the requested location", async () => {
			const { body } = await getCatalog(locationId);

			expect(findProduct(body, productOnlyAtBId)).toBeUndefined();
			expect(findProduct(body, productWithoutLocationSkuId)).toBeUndefined();
		});

		it("omits option values not present on any active sku at that location", async () => {
			const { body } = await getCatalog(locationId);
			const product = findProduct(body, productId);

			const valueIds = product?.options.flatMap((option) =>
				option.values.map((value) => value.optionValueId),
			);
			// largeValueId is only on skuLargeId, whose locationSku is draft.
			expect(valueIds).not.toContain(largeValueId);
			expect(valueIds).toEqual(
				expect.arrayContaining([smallValueId, mediumValueId]),
			);
		});

		it("groups multiple skus under a single product object without duplicates", async () => {
			const { body } = await getCatalog(locationId);

			const matching = body.products.filter(
				(product) => product.productId === productId,
			);
			expect(matching).toHaveLength(1);

			const skuIds = matching[0].skus.map((sku) => sku.skuId);
			expect(new Set(skuIds).size).toBe(skuIds.length);

			const optionIds = matching[0].options.map((option) => option.optionId);
			expect(new Set(optionIds).size).toBe(optionIds.length);
		});

		it("returns an empty products list when an active location has zero active locationSkus", async () => {
			const { status, body } = await getCatalog(emptyLocationId);

			expect(status).toBe(200);
			expect(body.locationId).toBe(emptyLocationId);
			expect(body.products).toEqual([]);
		});
	});
});
