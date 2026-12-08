import type { PayloadRequest } from "payload";
import {
	readScope,
	relationId,
	SCOPE_COLLECTION,
	SCOPE_LEVELS,
	type ScopeLevel,
} from "./common";

/** "Harbour St → Moose T-Shirt (internal, allowOnly)" */
export async function buildRuleLabel(
	req: PayloadRequest,
	rule: Record<string, unknown>,
): Promise<string | null> {
	const scope = readScope(
		Object.fromEntries(SCOPE_LEVELS.map((level) => [level, rule[level]])),
	);
	const productId = relationId(rule.product);
	if (!scope || productId === null) return null;

	const [tenant, product] = await Promise.all([
		req.payload.findByID({
			collection: SCOPE_COLLECTION[scope.level],
			id: scope.id,
			depth: 0,
			req,
		}),
		req.payload.findByID({
			collection: "products",
			id: productId,
			depth: 0,
			req,
		}),
	]);
	return `${tenant.title} → ${product.title} (${rule.source}, ${rule.mode})`;
}

/**
 * Rebuilds the labels of every rule pointing at a renamed tenant or product.
 * The label is only a display summary, so it is written straight to the
 * database: this skips rule validation (an old rule that no longer validates
 * must not block a rename) and does not add a version to the rule's history.
 * It also keeps `updatedAt`, which feeds `availabilityVersion`: a rename does
 * not change availability, so it must not invalidate quotes.
 */
export async function refreshRuleLabels(
	req: PayloadRequest,
	field: ScopeLevel | "product",
	id: number,
): Promise<void> {
	const { docs } = await req.payload.find({
		collection: "availabilityRules",
		where: { [field]: { equals: id } },
		pagination: false,
		depth: 0,
		req,
	});
	for (const rule of docs) {
		const label = await buildRuleLabel(
			req,
			rule as unknown as Record<string, unknown>,
		);
		if (label !== null && label !== rule.label) {
			await req.payload.db.updateOne({
				collection: "availabilityRules",
				id: rule.id,
				data: { label, updatedAt: rule.updatedAt },
				req,
			});
		}
	}
}

/** afterChange hook for a collection whose title appears in rule labels. */
export const refreshRuleLabelsOnRename =
	(field: ScopeLevel | "product") =>
	async ({
		doc,
		previousDoc,
		operation,
		req,
	}: {
		doc: { id: number; title?: string };
		previousDoc?: { title?: string };
		operation: string;
		req: PayloadRequest;
	}) => {
		if (operation === "update" && previousDoc?.title !== doc.title) {
			await refreshRuleLabels(req, field, doc.id);
		}
		return doc;
	};
