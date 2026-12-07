import { APIError, type PayloadRequest } from "payload";

/**
 * Deleting catalog entries that other records point at silently clears those
 * relationships. For availability rules that can widen what is sellable (an
 * allowlist losing its only value), and for SKUs it leaves a SKU without a
 * value for an option. So these deletes are refused; archive instead.
 */

const liveRulesUsing = async (
	req: PayloadRequest,
	field: "optionValues" | "skus",
	id: number,
): Promise<number[]> => {
	const { docs } = await req.payload.find({
		collection: "availabilityRules",
		where: {
			and: [{ [field]: { in: [id] } }, { status: { not_equals: "archived" } }],
		},
		pagination: false,
		depth: 0,
		select: {},
		req,
	});
	return docs.map((doc) => doc.id);
};

export async function assertOptionValueDeletable(
	req: PayloadRequest,
	id: number,
): Promise<void> {
	const rules = await liveRulesUsing(req, "optionValues", id);
	if (rules.length > 0) {
		throw new APIError(
			`This value is used by availability rule(s) ${rules.join(", ")}. Edit or archive those rules first, or archive the value instead.`,
			409,
		);
	}
	const { totalDocs } = await req.payload.count({
		collection: "skus",
		where: { productOptionValues: { in: [id] } },
		req,
	});
	if (totalDocs > 0) {
		throw new APIError(
			`This value is used by ${totalDocs} SKU(s). Archive the value instead of deleting it.`,
			409,
		);
	}
}

export async function assertSkuDeletable(
	req: PayloadRequest,
	id: number,
): Promise<void> {
	const rules = await liveRulesUsing(req, "skus", id);
	if (rules.length > 0) {
		throw new APIError(
			`This SKU is used by availability rule(s) ${rules.join(", ")}. Edit or archive those rules first.`,
			409,
		);
	}
}

/**
 * A SKU is one value for each of its product's options: every value must
 * belong to the product, no option may appear twice, and every active option
 * needs a value.
 */
export async function assertValidSkuValues(
	req: PayloadRequest,
	productId: number,
	valueIds: number[],
): Promise<void> {
	const [options, values] = await Promise.all([
		req.payload.find({
			collection: "productOptions",
			where: { product: { equals: productId } },
			pagination: false,
			depth: 0,
			req,
		}),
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

	const valueById = new Map(values.docs.map((value) => [value.id, value]));
	const optionIds = new Set(options.docs.map((option) => option.id));
	const foreign = valueIds.filter((id) => {
		const value = valueById.get(id);
		return !value || !optionIds.has(value.productOption as number);
	});
	if (foreign.length > 0) {
		throw new APIError(
			`Option values ${foreign.join(", ")} do not belong to this product.`,
			400,
		);
	}

	const perOption = new Map<number, number>();
	for (const id of valueIds) {
		const optionId = valueById.get(id)?.productOption as number;
		perOption.set(optionId, (perOption.get(optionId) ?? 0) + 1);
	}
	for (const option of options.docs) {
		const count = perOption.get(option.id) ?? 0;
		if (count > 1) {
			throw new APIError(
				`A SKU cannot have more than one value for "${option.title}".`,
				400,
			);
		}
		if (count === 0 && option.status === "active") {
			throw new APIError(`This SKU has no value for "${option.title}".`, 400);
		}
	}
}
