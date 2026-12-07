import type { Payload, PayloadRequest, Where } from "payload";
import { relationId } from "./common";

/**
 * SKU labels are shown in admin pickers, e.g. "Moose T-Shirt — Black / Flat / Small".
 * Values are listed in option order (the order options were created, the same
 * order the configurator API uses), so every SKU of a product reads the same way.
 */
export async function buildSkuLabel(
	req: PayloadRequest,
	productId: number,
	valueIds: number[],
): Promise<string> {
	const [product, values] = await Promise.all([
		req.payload
			.findByID({ collection: "products", id: productId, depth: 0, req })
			.catch(() => null),
		valueIds.length > 0
			? req.payload.find({
					collection: "productOptionValues",
					where: { id: { in: valueIds } },
					pagination: false,
					depth: 0,
					req,
				})
			: Promise.resolve({ docs: [] }),
	]);

	const optionOrder = (doc: { productOption: unknown }) =>
		relationId(doc.productOption) ?? Number.MAX_SAFE_INTEGER;
	const titles = [...values.docs]
		.sort((a, b) => optionOrder(a) - optionOrder(b))
		.map((doc) => doc.title);

	const productTitle = product?.title ?? `Product ${productId}`;
	return titles.length > 0
		? `${productTitle} — ${titles.join(" / ")}`
		: productTitle;
}

/**
 * Re-saves the matching SKUs so their beforeChange hook rebuilds the label.
 * Called when a product or option value title changes.
 */
export async function refreshSkuLabels(
	req: PayloadRequest,
	where: Where,
): Promise<void> {
	await req.payload.update({
		collection: "skus",
		where,
		data: {},
		depth: 0,
		req,
	});
}

/**
 * Fills in `label` on SKUs created before SKU labels existed. Safe to run more
 * than once: it only touches SKUs without a label. Returns how many it labelled.
 */
export async function backfillSkuLabels(payload: Payload): Promise<number> {
	const { docs } = await payload.update({
		collection: "skus",
		where: { or: [{ label: { exists: false } }, { label: { equals: "" } }] },
		data: {},
		depth: 0,
	});
	return docs.length;
}
