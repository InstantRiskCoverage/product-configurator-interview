import { getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import config from "@/payload.config";

let payload: Payload;

const runTag = `locsku-${Date.now()}`;

let clientId: number;
let organizationId: number;
let locationId: number;
let otherLocationId: number;
let productId: number;
let skuId: number;
let otherSkuId: number;

const createdLocationSkuIds: number[] = [];

const createLocationSku = async (data: {
	location?: number;
	sku?: number;
	status?: "draft" | "active" | "archived";
}) => {
	const created = await payload.create({
		collection: "locationSkus",
		depth: 0,
		// biome-ignore lint/suspicious/noExplicitAny: deliberately passing incomplete data in sad-path tests
		data: data as any,
	});
	createdLocationSkuIds.push(created.id);
	return created;
};

describe("LocationSkus", () => {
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

		const location = await payload.create({
			collection: "locations",
			data: {
				title: `${runTag} location A`,
				status: "active",
				organization: organizationId,
				address: "1 Location A St",
			},
		});
		locationId = location.id;

		const otherLocation = await payload.create({
			collection: "locations",
			data: {
				title: `${runTag} location B`,
				status: "active",
				organization: organizationId,
				address: "2 Location B St",
			},
		});
		otherLocationId = otherLocation.id;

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

		const sku = await payload.create({
			collection: "skus",
			data: { product: productId },
		});
		skuId = sku.id;

		const otherSku = await payload.create({
			collection: "skus",
			data: { product: productId },
		});
		otherSkuId = otherSku.id;
	});

	afterAll(async () => {
		for (const locationSkuId of createdLocationSkuIds) {
			await payload
				.delete({ collection: "locationSkus", id: locationSkuId })
				.catch(() => undefined);
		}
		await payload.delete({ collection: "skus", id: skuId });
		await payload.delete({ collection: "skus", id: otherSkuId });
		await payload.delete({ collection: "products", id: productId });
		await payload.delete({ collection: "locations", id: locationId });
		await payload.delete({ collection: "locations", id: otherLocationId });
		await payload.delete({ collection: "organizations", id: organizationId });
		await payload.delete({ collection: "clients", id: clientId });
	});

	describe("Happy Path", () => {
		it("creates a locationSku for an active location and sku and defaults status to active", async () => {
			const locationSku = await createLocationSku({
				location: locationId,
				sku: skuId,
			});

			expect(locationSku.id).toBeDefined();
			expect(locationSku.status).toBe("active");
			expect(locationSku.location).toBe(locationId);
			expect(locationSku.sku).toBe(skuId);
		});
	});

	describe("Sad Path", () => {
		it("throws a validation error when location is missing", async () => {
			await expect(createLocationSku({ sku: skuId })).rejects.toMatchObject({
				name: "ValidationError",
			});
		});

		it("throws a validation error when sku is missing", async () => {
			await expect(
				createLocationSku({ location: locationId }),
			).rejects.toMatchObject({ name: "ValidationError" });
		});

		it("throws a ValidationError for a duplicate (location, sku) pair", async () => {
			await createLocationSku({ location: locationId, sku: otherSkuId });

			await expect(
				createLocationSku({ location: locationId, sku: otherSkuId }),
			).rejects.toMatchObject({ name: "ValidationError" });
		});
	});

	describe("Edge Cases", () => {
		it("allows updating an existing locationSku status without a duplicate-pair error", async () => {
			const locationSku = await createLocationSku({
				location: otherLocationId,
				sku: otherSkuId,
			});

			const updated = await payload.update({
				collection: "locationSkus",
				id: locationSku.id,
				data: { status: "draft" },
			});

			expect(updated.status).toBe("draft");
		});

		it("allows assigning the same sku to two different locations", async () => {
			const locationSkuForLocationA = await payload.find({
				collection: "locationSkus",
				where: {
					and: [
						{ location: { equals: locationId } },
						{ sku: { equals: skuId } },
					],
				},
			});
			expect(locationSkuForLocationA.totalDocs).toBe(1);

			const locationSkuForLocationB = await createLocationSku({
				location: otherLocationId,
				sku: skuId,
			});

			expect(locationSkuForLocationB.location).toBe(otherLocationId);
			expect(locationSkuForLocationB.sku).toBe(skuId);
		});
	});
});
