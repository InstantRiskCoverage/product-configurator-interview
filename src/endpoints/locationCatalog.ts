// src/endpoints/locationCatalog.ts
import type { Endpoint, PayloadRequest } from "payload";

type RelationshipValue = number | string | { id: number | string } | null;

// Relationship values can arrive as a raw id or a populated object.
const normalizeRelationshipValue = (val: unknown) =>
	typeof val === "object" && val !== null
		? (val as { id: number | string }).id
		: val;

const toNumericIds = (values: readonly RelationshipValue[] | null | undefined) =>
	(values ?? [])
		.map((value) => normalizeRelationshipValue(value))
		.filter((value): value is number => typeof value === "number");

const unique = (ids: number[]) => [...new Set(ids)];

const byNumericId = <T extends { id: number }>(a: T, b: T) => a.id - b.id;

const locationIdPattern = /^[1-9]\d*$/;

export const locationCatalogHandler = async (req: PayloadRequest) => {
	const locationIdParam = req.routeParams?.locationId;

	if (
		typeof locationIdParam !== "string" ||
		!locationIdPattern.test(locationIdParam)
	) {
		return Response.json(
			{ message: "locationId must be a positive integer." },
			{ status: 400 },
		);
	}
	const locationId = Number(locationIdParam);
	if (!Number.isSafeInteger(locationId)) {
		return Response.json(
			{ message: "locationId must be a positive integer." },
			{ status: 400 },
		);
	}

	const { payload } = req;

	const locationResult = await payload.find({
		collection: "locations",
		where: { id: { equals: locationId } },
		depth: 0,
		limit: 1,
		pagination: false,
		req,
	});
	const location = locationResult.docs[0];

	if (!location || location.status !== "active") {
		return Response.json(
			{ message: `Location ${locationId} not found.` },
			{ status: 404 },
		);
	}

	const emptyCatalog = {
		locationId: location.id,
		title: location.title,
		products: [],
	};

	// 1. Active bridge rows for this location only.
	const locationSkus = await payload.find({
		collection: "locationSkus",
		where: {
			and: [
				{ location: { equals: locationId } },
				{ status: { equals: "active" } },
			],
		},
		depth: 0,
		pagination: false,
		req,
	});
	const assignedSkuIds = unique(
		locationSkus.docs.flatMap((locationSku) =>
			toNumericIds([locationSku.sku as RelationshipValue]),
		),
	);
	if (assignedSkuIds.length === 0) return Response.json(emptyCatalog);

	// 2. Skus assigned at this location.
	const skus = await payload.find({
		collection: "skus",
		where: { id: { in: assignedSkuIds } },
		depth: 0,
		pagination: false,
		req,
	});

	// 3. Active products owning those skus.
	const candidateProductIds = unique(
		skus.docs.flatMap((sku) =>
			toNumericIds([sku.product as RelationshipValue]),
		),
	);
	const products =
		candidateProductIds.length === 0
			? { docs: [] }
			: await payload.find({
					collection: "products",
					where: {
						and: [
							{ id: { in: candidateProductIds } },
							{ status: { equals: "active" } },
						],
					},
					depth: 0,
					pagination: false,
					req,
				});
	const activeProductsById = new Map(
		products.docs.map((product) => [product.id, product]),
	);

	// 4. Active option values, then active options they belong to.
	const candidateOptionValueIds = unique(
		skus.docs.flatMap((sku) => toNumericIds(sku.productOptionValues)),
	);
	const optionValues =
		candidateOptionValueIds.length === 0
			? { docs: [] }
			: await payload.find({
					collection: "productOptionValues",
					where: {
						and: [
							{ id: { in: candidateOptionValueIds } },
							{ status: { equals: "active" } },
						],
					},
					depth: 0,
					pagination: false,
					req,
				});

	const candidateOptionIds = unique(
		optionValues.docs.flatMap((optionValue) =>
			toNumericIds([optionValue.productOption as RelationshipValue]),
		),
	);
	const options =
		candidateOptionIds.length === 0
			? { docs: [] }
			: await payload.find({
					collection: "productOptions",
					where: {
						and: [
							{ id: { in: candidateOptionIds } },
							{ status: { equals: "active" } },
						],
					},
					depth: 0,
					pagination: false,
					req,
				});
	const activeOptionsById = new Map(
		options.docs.map((option) => [option.id, option]),
	);

	// An option value qualifies only if it and its option are both active.
	const optionIdByOptionValueId = new Map<number, number>();
	for (const optionValue of optionValues.docs) {
		const [optionId] = toNumericIds([
			optionValue.productOption as RelationshipValue,
		]);
		if (optionId !== undefined && activeOptionsById.has(optionId)) {
			optionIdByOptionValueId.set(optionValue.id, optionId);
		}
	}
	const activeOptionValuesById = new Map(
		optionValues.docs
			.filter((optionValue) => optionIdByOptionValueId.has(optionValue.id))
			.map((optionValue) => [optionValue.id, optionValue]),
	);

	// 5. Group available skus by product and derive options.
	const catalogProducts = [...activeProductsById.values()]
		.sort(byNumericId)
		.map((product) => {
			const productSkus = skus.docs
				.filter((sku) =>
					toNumericIds([sku.product as RelationshipValue]).includes(
						product.id,
					),
				)
				.sort(byNumericId);

			const valueIdsByOptionId = new Map<number, Set<number>>();

			const catalogSkus = productSkus.map((sku) => {
				const skuOptionValues = unique(toNumericIds(sku.productOptionValues))
					.filter((optionValueId) =>
						activeOptionValuesById.has(optionValueId),
					)
					.sort((a, b) => a - b)
					.map((optionValueId) => {
						const optionId = optionIdByOptionValueId.get(
							optionValueId,
						) as number;
						const optionValueIds =
							valueIdsByOptionId.get(optionId) ?? new Set<number>();
						optionValueIds.add(optionValueId);
						valueIdsByOptionId.set(optionId, optionValueIds);
						return { optionId, optionValueId };
					});
				return { skuId: sku.id, optionValues: skuOptionValues };
			});

			const catalogOptions = [...valueIdsByOptionId.entries()]
				.sort(([a], [b]) => a - b)
				.map(([optionId, optionValueIds]) => {
					const option = activeOptionsById.get(optionId);
					return {
						optionId,
						title: option?.title,
						handle: option?.handle,
						values: [...optionValueIds]
							.sort((a, b) => a - b)
							.map((optionValueId) => {
								const optionValue = activeOptionValuesById.get(optionValueId);
								return {
									optionValueId,
									title: optionValue?.title,
									handle: optionValue?.handle,
								};
							}),
					};
				});

			return {
				productId: product.id,
				title: product.title,
				handle: product.handle,
				skus: catalogSkus,
				options: catalogOptions,
			};
		})
		.filter((catalogProduct) => catalogProduct.skus.length > 0);

	return Response.json({
		locationId: location.id,
		title: location.title,
		products: catalogProducts,
	});
};

export const locationCatalogEndpoint: Endpoint = {
	path: "/:locationId/catalog",
	method: "get",
	handler: locationCatalogHandler,
};
