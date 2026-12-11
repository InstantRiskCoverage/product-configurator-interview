import { getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import config from "@/payload.config";

let payload: Payload;

const runTag = `cascade-${Date.now()}`;

let clientId: number;
let organizationId: number;
let productId: number;

// Everything created per test, so afterAll can clean up whatever survived.
const createdLocationIds: number[] = [];
const createdSkuIds: number[] = [];
const createdLocationSkuIds: number[] = [];

let counter = 0;

const createLocation = async () => {
	counter += 1;
	const location = await payload.create({
		collection: "locations",
		data: {
			title: `${runTag} location ${counter}`,
			status: "active",
			organization: organizationId,
			address: `${counter} Cascade St`,
		},
	});
	createdLocationIds.push(location.id);
	return location.id;
};

const createSku = async () => {
	const sku = await payload.create({
		collection: "skus",
		data: { product: productId },
	});
	createdSkuIds.push(sku.id);
	return sku.id;
};

const createLocationSku = async (locationId: number, skuId: number) => {
	const locationSku = await payload.create({
		collection: "locationSkus",
		depth: 0,
		data: { location: locationId, sku: skuId, status: "active" },
	});
	createdLocationSkuIds.push(locationSku.id);
	return locationSku.id;
};

const findLocationSkuIds = async (
	where: { location: { equals: number } } | { sku: { equals: number } },
) => {
	const result = await payload.find({
		collection: "locationSkus",
		where,
		depth: 0,
		pagination: false,
	});
	return result.docs.map((locationSku) => locationSku.id).sort((a, b) => a - b);
};

describe("Cascade delete of locationSkus", () => {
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

		const product = await payload.create({
			collection: "products",
			data: {
				title: `${runTag} product`,
				status: "active",
				handle: `${runTag}-product`,
				attributes: {},
			},
		});
		productId = product.id;
	});

	afterAll(async () => {
		for (const locationSkuId of createdLocationSkuIds) {
			await payload
				.delete({ collection: "locationSkus", id: locationSkuId })
				.catch(() => undefined);
		}
		for (const skuId of createdSkuIds) {
			await payload
				.delete({ collection: "skus", id: skuId })
				.catch(() => undefined);
		}
		for (const locationId of createdLocationIds) {
			await payload
				.delete({ collection: "locations", id: locationId })
				.catch(() => undefined);
		}
		await payload.delete({ collection: "products", id: productId });
		await payload.delete({ collection: "organizations", id: organizationId });
		await payload.delete({ collection: "clients", id: clientId });
	});

	describe("Happy Path", () => {
		it("deleting a location removes its locationSkus and leaves other locations' rows intact", async () => {
			const locationId = await createLocation();
			const otherLocationId = await createLocation();
			const skuId = await createSku();
			const otherSkuId = await createSku();

			await createLocationSku(locationId, skuId);
			await createLocationSku(locationId, otherSkuId);
			const otherLocationSkuId = await createLocationSku(
				otherLocationId,
				skuId,
			);

			await expect(
				payload.delete({ collection: "locations", id: locationId }),
			).resolves.toMatchObject({ id: locationId });

			expect(
				await findLocationSkuIds({ location: { equals: locationId } }),
			).toEqual([]);
			expect(
				await findLocationSkuIds({ location: { equals: otherLocationId } }),
			).toEqual([otherLocationSkuId]);
		});

		it("deleting a sku removes its locationSkus and leaves other skus' rows intact", async () => {
			const locationId = await createLocation();
			const otherLocationId = await createLocation();
			const skuId = await createSku();
			const otherSkuId = await createSku();

			await createLocationSku(locationId, skuId);
			await createLocationSku(otherLocationId, skuId);
			const otherLocationSkuId = await createLocationSku(
				locationId,
				otherSkuId,
			);

			await expect(
				payload.delete({ collection: "skus", id: skuId }),
			).resolves.toMatchObject({ id: skuId });

			expect(await findLocationSkuIds({ sku: { equals: skuId } })).toEqual([]);
			expect(await findLocationSkuIds({ sku: { equals: otherSkuId } })).toEqual(
				[otherLocationSkuId],
			);
		});
	});

	describe("Sad Path", () => {
		it("rejects deleting a non-existent location and leaves locationSkus untouched", async () => {
			const locationId = await createLocation();
			const skuId = await createSku();
			const locationSkuId = await createLocationSku(locationId, skuId);

			await expect(
				payload.delete({ collection: "locations", id: 999_999_999 }),
			).rejects.toMatchObject({ status: 404 });

			expect(
				await findLocationSkuIds({ location: { equals: locationId } }),
			).toEqual([locationSkuId]);
		});

		it("rejects deleting a non-existent sku and leaves locationSkus untouched", async () => {
			const locationId = await createLocation();
			const skuId = await createSku();
			const locationSkuId = await createLocationSku(locationId, skuId);

			await expect(
				payload.delete({ collection: "skus", id: 999_999_999 }),
			).rejects.toMatchObject({ status: 404 });

			expect(await findLocationSkuIds({ sku: { equals: skuId } })).toEqual([
				locationSkuId,
			]);
		});
	});

	describe("Edge Cases", () => {
		it("deleting a location with zero locationSkus succeeds as a no-op", async () => {
			const locationId = await createLocation();

			await expect(
				payload.delete({ collection: "locations", id: locationId }),
			).resolves.toMatchObject({ id: locationId });
		});

		it("deleting a sku with zero locationSkus succeeds as a no-op", async () => {
			const skuId = await createSku();

			await expect(
				payload.delete({ collection: "skus", id: skuId }),
			).resolves.toMatchObject({ id: skuId });
		});

		it("deleting a location removes locationSkus of every status (draft, active, archived)", async () => {
			const locationId = await createLocation();
			const skuIds = [await createSku(), await createSku(), await createSku()];
			const statuses = ["draft", "active", "archived"] as const;
			for (const [index, status] of statuses.entries()) {
				const locationSku = await payload.create({
					collection: "locationSkus",
					depth: 0,
					data: { location: locationId, sku: skuIds[index], status },
				});
				createdLocationSkuIds.push(locationSku.id);
			}

			await payload.delete({ collection: "locations", id: locationId });

			expect(
				await findLocationSkuIds({ location: { equals: locationId } }),
			).toEqual([]);
		});

		it("bulk-deleting locations by query cascades each one's locationSkus", async () => {
			const locationId = await createLocation();
			const otherLocationId = await createLocation();
			const skuId = await createSku();
			await createLocationSku(locationId, skuId);
			await createLocationSku(otherLocationId, skuId);

			await payload.delete({
				collection: "locations",
				where: { id: { in: [locationId, otherLocationId] } },
			});

			expect(await findLocationSkuIds({ sku: { equals: skuId } })).toEqual([]);
		});
	});
});
