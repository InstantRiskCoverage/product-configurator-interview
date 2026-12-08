import type { PayloadRequest } from "payload";
import { relationId } from "./common";

/** "Harbour St → Moose T-Shirt", so admin lists and pickers are readable. */
export async function buildGrantLabel(
	req: PayloadRequest,
	grant: Record<string, unknown>,
): Promise<string | null> {
	const clientId = relationId(grant.client);
	const productId = relationId(grant.product);
	if (clientId === null || productId === null) return null;

	const [client, product] = await Promise.all([
		req.payload.findByID({
			collection: "clients",
			id: clientId,
			depth: 0,
			disableErrors: true,
			req,
		}),
		req.payload.findByID({
			collection: "products",
			id: productId,
			depth: 0,
			disableErrors: true,
			req,
		}),
	]);
	// A missing client or product fails the relationship validation instead
	if (!client || !product) return null;
	return `${client.title} → ${product.title}`;
}

/**
 * afterChange hook for clients and products: rebuilds the labels of grants
 * that point at a renamed record. Written straight to the database, like rule
 * labels, so a rename never adds a version to the grant's history, and with
 * the stored `updatedAt`, so it does not change `availabilityVersion`.
 */
export const refreshGrantLabelsOnRename =
	(field: "client" | "product") =>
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
		if (operation !== "update" || previousDoc?.title === doc.title) return doc;
		const { docs } = await req.payload.find({
			collection: "catalogGrants",
			where: { [field]: { equals: doc.id } },
			pagination: false,
			depth: 0,
			req,
		});
		for (const grant of docs) {
			const label = await buildGrantLabel(
				req,
				grant as unknown as Record<string, unknown>,
			);
			if (label !== null && label !== grant.label) {
				await req.payload.db.updateOne({
					collection: "catalogGrants",
					id: grant.id,
					data: { label, updatedAt: grant.updatedAt },
					req,
				});
			}
		}
		return doc;
	};
