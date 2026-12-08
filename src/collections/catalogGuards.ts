import { APIError, type PayloadRequest } from "payload";

/**
 * Deleting or re-parenting catalog entries that other records point at would
 * silently change those records. For availability rules that can widen what
 * is sellable (an allowlist losing its only value), and for SKUs it leaves a
 * SKU without a value for an option. So these changes are refused; archive
 * instead.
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

/**
 * Refuses to delete or move (to another option) an option value that a SKU or
 * a non-archived rule uses. Moving it would change which option a rule's
 * allowlist restricts, or give a SKU two values for one option.
 */
export async function assertOptionValueUnused(
	req: PayloadRequest,
	id: number,
	action: "delete" | "move",
): Promise<void> {
	const verb = action === "delete" ? "deleted" : "moved to another option";
	const rules = await liveRulesUsing(req, "optionValues", id);
	if (rules.length > 0) {
		throw new APIError(
			`This value is used by availability rule(s) ${rules.join(", ")}, so it cannot be ${verb}. Edit or archive those rules first, or archive the value instead.`,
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
			`This value is used by ${totalDocs} SKU(s), so it cannot be ${verb}. Archive the value instead.`,
			409,
		);
	}
}

/**
 * Refuses to delete an option, or move it to another product, while it still
 * has values: those values, their SKUs and any rules using them would no
 * longer belong to the product.
 */
export async function assertOptionEmpty(
	req: PayloadRequest,
	id: number,
	action: "delete" | "move",
): Promise<void> {
	const { totalDocs } = await req.payload.count({
		collection: "productOptionValues",
		where: { productOption: { equals: id } },
		req,
	});
	if (totalDocs > 0) {
		const verb = action === "delete" ? "deleted" : "moved to another product";
		throw new APIError(
			`This option has ${totalDocs} value(s), so it cannot be ${verb}. Archive the option instead.`,
			409,
		);
	}
}

export async function assertSkuUnused(
	req: PayloadRequest,
	id: number,
	action: "delete" | "move",
): Promise<void> {
	const rules = await liveRulesUsing(req, "skus", id);
	if (rules.length > 0) {
		throw new APIError(
			`Cannot ${action} this SKU while it is used by availability rule(s) ${rules.join(", ")}. Edit or archive those rules first.`,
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

/** Something that points at a record, for the delete guards below. */
interface Reference {
	collection:
		| "productOptions"
		| "skus"
		| "availabilityRules"
		| "catalogGrants"
		| "organizations"
		| "locations"
		| "users";
	field: string;
	noun: string;
}

const RULES = (field: string): Reference => ({
	collection: "availabilityRules",
	field,
	noun: "availability rule(s) (archived ones count too)",
});
const USERS = (field: string): Reference => ({
	collection: "users",
	field,
	noun: "user(s)",
});

/** What points at each kind of record that can be refused deletion. */
export const REFERENCES = {
	products: [
		{ collection: "catalogGrants", field: "product", noun: "catalog grant(s)" },
		{ collection: "productOptions", field: "product", noun: "option(s)" },
		{ collection: "skus", field: "product", noun: "SKU(s)" },
		RULES("product"),
	],
	clients: [
		{ collection: "catalogGrants", field: "client", noun: "catalog grant(s)" },
		{ collection: "organizations", field: "client", noun: "organization(s)" },
		RULES("client"),
		USERS("client"),
	],
	organizations: [
		{ collection: "locations", field: "organization", noun: "location(s)" },
		RULES("organization"),
		USERS("organization"),
	],
	locations: [RULES("location"), USERS("location")],
} satisfies Record<string, Reference[]>;

/**
 * beforeDelete hook: refuses to delete a product or tenant while anything still
 * points at it. The database would otherwise either refuse with a raw error
 * (a 500) or clear the reference, leaving e.g. a rule with no tenant or a
 * customer user bound to nothing. Archive it instead.
 */
export const refuseDeleteWhileReferenced =
	(what: keyof typeof REFERENCES, title: string) =>
	async ({ id, req }: { id: number | string; req: PayloadRequest }) => {
		const counts = await Promise.all(
			REFERENCES[what].map(async ({ collection, field, noun }) => {
				const { totalDocs } = await req.payload.count({
					collection,
					where: { [field]: { equals: id } },
					req,
				});
				return totalDocs > 0 ? `${totalDocs} ${noun}` : null;
			}),
		);
		const inUse = counts.filter((count) => count !== null);
		if (inUse.length > 0) {
			throw new APIError(
				`This ${title} is still used by ${inUse.join(", ")}, so it cannot be deleted. Archive it instead.`,
				409,
			);
		}
	};
