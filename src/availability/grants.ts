import type { Payload, PayloadRequest } from "payload";
import { relationId } from "@/collections/common";

export interface ActiveGrant {
	id: number;
	clientId: number;
	productId: number;
	updatedAt: string;
}

/** Shared by the storefront and catalog access checks. Only active contracts grant access. */
export async function loadActiveGrants(
	payload: Payload,
	clientId: number,
	productId?: number,
	req?: PayloadRequest,
): Promise<Map<number, ActiveGrant>> {
	const { docs } = await payload.find({
		collection: "catalogGrants",
		where: {
			and: [
				{ client: { equals: clientId } },
				{ status: { equals: "active" } },
				...(productId === undefined
					? []
					: [{ product: { equals: productId } }]),
			],
		},
		select: { product: true, updatedAt: true },
		depth: 0,
		pagination: false,
		overrideAccess: true,
		req,
	});
	const grants = new Map<number, ActiveGrant>();
	for (const doc of docs) {
		const id = relationId(doc.product);
		if (id !== null)
			grants.set(id, {
				id: doc.id,
				clientId,
				productId: id,
				updatedAt: doc.updatedAt,
			});
	}
	return grants;
}
