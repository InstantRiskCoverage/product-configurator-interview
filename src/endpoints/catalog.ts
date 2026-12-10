import type { Endpoint } from "payload";
import { type CatalogScope, resolveCatalog } from "../catalog/resolveCatalog";

export const catalogEndpoint = (scope: CatalogScope): Endpoint => ({
	path: "/:id/catalog",
	method: "get",
	handler: async (req) => {
		if (!req.user) {
			return Response.json({ error: "Unauthorized" }, { status: 401 });
		}

		const id = Number(req.routeParams?.id);
		if (!Number.isInteger(id) || id < 1) {
			return Response.json({ error: "Not found" }, { status: 404 });
		}

		const catalog = await resolveCatalog(req.payload, scope, id, req);
		if (!catalog) {
			return Response.json({ error: "Not found" }, { status: 404 });
		}

		return Response.json(catalog);
	},
});
