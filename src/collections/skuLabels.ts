import type { Payload, PayloadRequest, Where } from "payload";
import { relationId, relationIds } from "./common";

/** What a SKU's label is built from. */
interface SkuMakeup {
	productId: number;
	valueIds: number[];
}

/**
 * Builds labels for several SKUs with two queries in total, e.g.
 * "Moose T-Shirt — Black / Flat / Small". Values are listed in option order
 * (the order options were created, the same order the configurator API uses),
 * so every SKU of a product reads the same way.
 */
async function buildSkuLabels(
	payload: Payload,
	skus: SkuMakeup[],
	req?: PayloadRequest,
): Promise<string[]> {
	const productIds = [...new Set(skus.map((sku) => sku.productId))];
	const valueIds = [...new Set(skus.flatMap((sku) => sku.valueIds))];
	const [products, values] = await Promise.all([
		productIds.length > 0
			? payload.find({
					collection: "products",
					where: { id: { in: productIds } },
					pagination: false,
					depth: 0,
					select: { title: true },
					req,
				})
			: Promise.resolve({ docs: [] }),
		valueIds.length > 0
			? payload.find({
					collection: "productOptionValues",
					where: { id: { in: valueIds } },
					pagination: false,
					depth: 0,
					select: { title: true, productOption: true },
					req,
				})
			: Promise.resolve({ docs: [] }),
	]);
	const productTitle = new Map(products.docs.map((doc) => [doc.id, doc.title]));
	const valueById = new Map(values.docs.map((doc) => [doc.id, doc]));
	const optionOrder = (doc: { productOption: unknown }) =>
		relationId(doc.productOption) ?? Number.MAX_SAFE_INTEGER;

	return skus.map(({ productId, valueIds }) => {
		const titles = valueIds
			.flatMap((id) => valueById.get(id) ?? [])
			.sort((a, b) => optionOrder(a) - optionOrder(b))
			.map((doc) => doc.title);
		const product = productTitle.get(productId) ?? `Product ${productId}`;
		return titles.length > 0 ? `${product} — ${titles.join(" / ")}` : product;
	});
}

/** The label for one SKU, used when the SKU itself is saved. */
export async function buildSkuLabel(
	req: PayloadRequest,
	productId: number,
	valueIds: number[],
): Promise<string> {
	const [label] = await buildSkuLabels(
		req.payload,
		[{ productId, valueIds }],
		req,
	);
	return label;
}

/**
 * Rebuilds the labels of the matching SKUs, e.g. after a product or option
 * value is renamed. The label is only a display summary, so it is written
 * straight to the database: an older SKU that no longer passes validation is
 * relabelled too instead of being skipped, and nothing is re-validated.
 * Returns how many labels changed.
 */
export async function refreshSkuLabels(
	payload: Payload,
	where: Where,
	req?: PayloadRequest,
): Promise<number> {
	const { docs } = await payload.find({
		collection: "skus",
		where,
		pagination: false,
		depth: 0,
		select: { label: true, product: true, productOptionValues: true },
		req,
	});
	const skus = docs.flatMap((doc) => {
		const productId = relationId(doc.product);
		return productId === null
			? []
			: [
					{
						doc,
						productId,
						valueIds: relationIds(doc.productOptionValues),
					},
				];
	});
	const labels = await buildSkuLabels(payload, skus, req);
	let changed = 0;
	for (const [index, { doc }] of skus.entries()) {
		if (labels[index] === doc.label) continue;
		await payload.db.updateOne({
			collection: "skus",
			id: doc.id,
			data: { label: labels[index] },
			req,
		});
		changed += 1;
	}
	return changed;
}

/**
 * Fills in `label` on SKUs created before SKU labels existed. Safe to run more
 * than once: it only touches SKUs without a label. Returns how many it labelled.
 */
export const backfillSkuLabels = (payload: Payload): Promise<number> =>
	refreshSkuLabels(payload, {
		or: [{ label: { exists: false } }, { label: { equals: "" } }],
	});

/**
 * Fills in `combinationKey` on SKUs created before it existed, by re-saving
 * their values (which runs the normal SKU checks). SKUs that fail, such as a
 * duplicate combination or a SKU with two values for one option, are left
 * alone and reported so staff can fix or archive them.
 */
export async function backfillSkuCombinationKeys(
	payload: Payload,
): Promise<{ keyed: number; problems: string[] }> {
	const { docs } = await payload.find({
		collection: "skus",
		where: { combinationKey: { exists: false } },
		pagination: false,
		depth: 0,
		sort: "id",
	});
	let keyed = 0;
	const problems: string[] = [];
	for (const sku of docs) {
		try {
			await payload.update({
				collection: "skus",
				id: sku.id,
				data: { productOptionValues: relationIds(sku.productOptionValues) },
				depth: 0,
			});
			keyed += 1;
		} catch (error) {
			problems.push(`SKU ${sku.id}: ${(error as Error).message}`);
		}
	}
	return { keyed, problems };
}
