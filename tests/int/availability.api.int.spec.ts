import {
	REST_DELETE,
	REST_GET,
	REST_PATCH,
	REST_POST,
} from "@payloadcms/next/routes";
import {
	getPayload,
	type Payload,
	type RowField,
	type SelectField,
	ValidationError,
	type Where,
} from "payload";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadTenant } from "@/availability/service";
import { isDuplicateRuleError } from "@/collections/AvailabilityRules";
import { isDuplicateGrantError } from "@/collections/CatalogGrants";
import { backfillSkuLabels } from "@/collections/skuLabels";
import { Users } from "@/collections/Users";
import config from "@/payload.config";
import type { User } from "@/payload-types";

// Runs against the throwaway database configured in vitest.config.mts.

let payload: Payload;

const restGet = REST_GET(config);
const restPost = REST_POST(config);
const restPatch = REST_PATCH(config);
const restDelete = REST_DELETE(config);

/** Calls the real /api route handler, the same way Next.js would. */
async function api(
	method: "GET" | "POST" | "PATCH" | "DELETE",
	path: string,
	{ apiKey, body }: { apiKey?: string; body?: unknown } = {},
) {
	const url = new URL(`http://localhost/api${path}`);
	const request = new Request(url, {
		method,
		headers: {
			"content-type": "application/json",
			...(apiKey ? { authorization: `users API-Key ${apiKey}` } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const slug = url.pathname.replace(/^\/api\//, "").split("/");
	const handler = {
		GET: restGet,
		POST: restPost,
		PATCH: restPatch,
		DELETE: restDelete,
	}[method];
	const response = await handler(request, {
		params: Promise.resolve({ slug }),
	});
	return { status: response.status, body: await response.json() };
}

const f = {} as {
	clientA: number;
	clientB: number;
	orgAWest: number;
	orgAEast: number;
	locA1: number; // A-West
	locA2: number; // A-East
	locB1: number;
	product: number;
	other: number;
	otherValue: number;
	size: { S: number; M: number };
	colour: { BLACK: number; RED: number };
	sku: Record<string, number>;
	clientRuleA: number;
	westExclude: number;
	internal: { user: User; key: string };
	customerEast: { user: User; key: string };
	customerB1: { user: User; key: string };
};

/** Access denied (403), or the document is invisible to this user (404). */
const deniedOrHidden = (error: unknown) =>
	[403, 404].includes((error as { status?: number }).status ?? 0);

const asCustomer = (who: { user: User }) => ({
	user: who.user,
	overrideAccess: false,
});

describe("availability rules + configurator API", () => {
	beforeAll(async () => {
		payload = await getPayload({ config: await config });
		const create = payload.create.bind(payload);

		const client = async (handle: string) =>
			(
				await create({
					collection: "clients",
					data: {
						handle,
						title: handle,
						status: "active",
						legal_name: handle,
						legal_address: "-",
					},
				})
			).id;
		const org = async (handle: string, clientId: number) =>
			(
				await create({
					collection: "organizations",
					data: { handle, title: handle, status: "active", client: clientId },
				})
			).id;
		const loc = async (title: string, orgId: number) =>
			(
				await create({
					collection: "locations",
					data: { title, status: "active", organization: orgId, address: "-" },
				})
			).id;

		f.clientA = await client("client-a");
		f.clientB = await client("client-b");
		f.orgAWest = await org("a-west", f.clientA);
		f.orgAEast = await org("a-east", f.clientA);
		const orgB = await org("b-main", f.clientB);
		f.locA1 = await loc("A1", f.orgAWest);
		f.locA2 = await loc("A2", f.orgAEast);
		f.locB1 = await loc("B1", orgB);

		f.product = (
			await create({
				collection: "products",
				data: { handle: "tee", title: "Tee", status: "active", attributes: {} },
			})
		).id;
		const option = async (handle: string, product: number) =>
			(
				await create({
					collection: "productOptions",
					data: { handle, title: handle, status: "active", product },
				})
			).id;
		const value = async (handle: string, productOption: number) =>
			(
				await create({
					collection: "productOptionValues",
					data: { handle, title: handle, status: "active", productOption },
				})
			).id;

		const sizeOpt = await option("tee-size", f.product);
		const colourOpt = await option("tee-colour", f.product);
		f.size = {
			S: await value("tee-s", sizeOpt),
			M: await value("tee-m", sizeOpt),
		};
		f.colour = {
			BLACK: await value("tee-black", colourOpt),
			RED: await value("tee-red", colourOpt),
		};
		f.sku = {};
		for (const [s, sizeId] of Object.entries(f.size)) {
			for (const [c, colourId] of Object.entries(f.colour)) {
				f.sku[`${s}-${c}`] = (
					await create({
						collection: "skus",
						data: {
							product: f.product,
							productOptionValues: [sizeId, colourId],
						},
					})
				).id;
			}
		}

		f.other = (
			await create({
				collection: "products",
				data: { handle: "mug", title: "Mug", status: "active", attributes: {} },
			})
		).id;
		f.otherValue = await value("mug-std", await option("mug-size", f.other));
		await create({
			collection: "skus",
			data: { product: f.other, productOptionValues: [f.otherValue] },
		});

		const user = async (email: string, data: Partial<User>) => {
			const key = `key-${email}`;
			const doc = await create({
				collection: "users",
				data: {
					email,
					password: "pw-not-used",
					enableAPIKey: true,
					apiKey: key,
					role: "customer",
					...data,
				},
			});
			return { user: { ...doc, collection: "users" } as User, key };
		};
		f.internal = await user("staff@test.local", { role: "internal" });
		f.customerEast = await user("east@test.local", {
			organization: f.orgAEast,
		});
		f.customerB1 = await user("b1@test.local", { location: f.locB1 });

		const rule = async (data: Record<string, unknown>) =>
			(
				await create({
					collection: "availabilityRules",
					data: {
						product: f.product,
						status: "active",
						source: "internal",
						...data,
					} as never,
				})
			).id;
		for (const client of [f.clientA, f.clientB]) {
			await create({
				collection: "catalogGrants",
				data: { client, product: f.product, status: "active" },
			});
		}
		// Inert (draft), so it changes no results; used to check customers
		// cannot touch another client's internal rules
		f.clientRuleA = await rule({
			client: f.clientA,
			mode: "block",
			status: "draft",
		});
		await rule({
			client: f.clientB,
			mode: "allowOnly",
			optionValues: [f.colour.BLACK],
		});
		f.westExclude = await rule({
			organization: f.orgAWest,
			mode: "exclude",
			optionValues: [f.size.S],
			reason: "Secret underwriting note",
		});
	});

	describe("explicit grants", () => {
		it("publishes prepared rules only after activation, and rechecks the grant at bind time", async () => {
			const path = `/v1/locations/${f.locA2}/products/mug`;
			const list = `/v1/locations/${f.locA2}/products`;
			const rule = await payload.create({
				collection: "availabilityRules",
				data: {
					client: f.clientA,
					product: f.other,
					source: "internal",
					status: "active",
					mode: "allowOnly",
					optionValues: [f.otherValue],
				},
			});
			expect((await api("GET", path)).status).toBe(404);
			const draft = await api("POST", "/catalogGrants", {
				apiKey: f.internal.key,
				body: { client: f.clientA, product: f.other },
			});
			expect(draft.status).toBe(201);
			expect(draft.body.doc.status).toBe("draft");
			const grant = draft.body.doc.id;
			const updateStatus = (status: "active" | "archived") =>
				payload.update({
					collection: "catalogGrants",
					id: grant,
					data: { status },
				});
			const listed = async () =>
				(await api("GET", list)).body.products.map(
					(product: { handle: string }) => product.handle,
				);
			expect(await listed()).not.toContain("mug");
			await updateStatus("active");
			expect(await listed()).toContain("mug");
			const quote = await api("GET", path);
			expect(quote.status).toBe(200);
			expect(quote.body.skus).toHaveLength(1);
			const body = {
				skuId: quote.body.skus[0].id,
				availabilityVersion: quote.body.availabilityVersion,
			};
			await updateStatus("archived");
			expect((await api("POST", `${path}/validate`, { body })).status).toBe(
				404,
			);
			expect(await listed()).not.toContain("mug");
			await updateStatus("active");
			expect(
				(await api("POST", `${path}/validate`, { body })).body,
			).toMatchObject({ valid: true, availabilityChanged: true });
			await payload.delete({ collection: "catalogGrants", id: grant });
			await payload.delete({ collection: "availabilityRules", id: rule.id });
		});

		it("keeps one grant per client and product and reserves grants for staff", async () => {
			const data = {
				client: f.clientA,
				product: f.product,
				status: "active" as const,
			};
			await expect(
				payload.create({ collection: "catalogGrants", data }),
			).rejects.toMatchObject({
				status: 409,
				message: expect.stringMatching(/already has a catalog grant/),
			});
			const duplicate = await api("POST", "/catalogGrants", {
				apiKey: f.internal.key,
				body: data,
			});
			expect(duplicate.status).toBe(409);

			// Moving another grant onto the same client and product clashes too
			const other = await payload.create({
				collection: "catalogGrants",
				data: { client: f.clientA, product: f.other, status: "draft" },
			});
			await expect(
				payload.update({
					collection: "catalogGrants",
					id: other.id,
					data: { product: f.product },
				}),
			).rejects.toMatchObject({ status: 409 });
			await payload.delete({ collection: "catalogGrants", id: other.id });

			const denied = await api("POST", "/catalogGrants", {
				apiKey: f.customerEast.key,
				body: { ...data, product: f.other },
			});
			expect(denied.status).toBe(403);
			expect(
				(await api("GET", "/catalogGrants", { apiKey: f.customerEast.key }))
					.status,
			).toBe(403);
		});

		it("reports a duplicate grant that slips past the check as 409 over REST", async () => {
			const create = () =>
				api("POST", "/catalogGrants", {
					apiKey: f.internal.key,
					body: { client: f.clientB, product: f.other, status: "draft" },
				});
			const responses = await Promise.all([create(), create(), create()]);
			const statuses = responses.map((r) => r.status);
			expect(statuses.filter((s) => s === 201)).toHaveLength(1);
			expect(statuses.filter((s) => s !== 201)).toEqual([409, 409]);
			const winner = responses.find((r) => r.status === 201);
			await payload.delete({
				collection: "catalogGrants",
				id: winner?.body.doc.id,
			});

			const dbError = new ValidationError({
				collection: "catalogGrants",
				errors: [{ message: "Value must be unique", path: "client_id" }],
			});
			expect(isDuplicateGrantError(dbError)).toBe(true);
			const relationError = new ValidationError({
				collection: "catalogGrants",
				errors: [{ message: "Invalid relationship", path: "client" }],
			});
			expect(isDuplicateGrantError(relationError)).toBe(false);
		});
	});

	describe("configurator API", () => {
		it("lists the products a location can sell", async () => {
			const res = await api("GET", `/v1/locations/${f.locA1}/products`);
			expect(res.status).toBe(200);
			expect(res.body.products).toHaveLength(1);
			expect(res.body.products[0]).toMatchObject({
				handle: "tee",
				skuCount: 2,
			});
		});

		it("returns pruned options and SKUs without leaking rules", async () => {
			const res = await api("GET", `/v1/locations/${f.locA1}/products/tee`);
			expect(res.status).toBe(200);
			expect(res.body.available).toBe(true);
			expect(res.body.skus.map((s: { id: number }) => s.id).sort()).toEqual(
				[f.sku["M-BLACK"], f.sku["M-RED"]].sort(),
			);
			const size = res.body.options.find(
				(o: { handle: string }) => o.handle === "tee-size",
			);
			expect(size.values.map((v: { id: number }) => v.id)).toEqual([f.size.M]);
			expect(res.body.explain).toBeUndefined();
			expect(JSON.stringify(res.body)).not.toContain("Secret");
		});

		it("applies the client's allowOnly at another client's location", async () => {
			const res = await api("GET", `/v1/locations/${f.locB1}/products/tee`);
			expect(res.body.skus).toHaveLength(2);
			expect(
				res.body.options.find(
					(o: { handle: string }) => o.handle === "tee-colour",
				).values,
			).toHaveLength(1);
		});

		it("answers 404 for unknown locations and products that are not sold there", async () => {
			expect(
				(await api("GET", `/v1/locations/${f.locA1}/products/mug`)).status,
			).toBe(404);
			expect(
				(await api("GET", `/v1/locations/${f.locA1}/products/nope`)).status,
			).toBe(404);
			expect(
				(
					await api("POST", `/v1/locations/${f.locA1}/products/mug/validate`, {
						body: { skuId: f.sku["M-RED"] },
					})
				).status,
			).toBe(404);
			expect(
				(
					await api("POST", `/v1/locations/${f.locA1}/products/nope/validate`, {
						body: { skuId: f.sku["M-RED"] },
					})
				).status,
			).toBe(404);
			expect((await api("GET", "/v1/locations/999999/products")).status).toBe(
				404,
			);
			expect((await api("GET", "/v1/locations/abc/products")).status).toBe(404);
		});

		it("answers 404 for locations that are not active, like unknown ones", async () => {
			const archivedOrg = await payload.create({
				collection: "organizations",
				data: {
					handle: "a-archived",
					title: "a-archived",
					status: "archived",
					client: f.clientA,
				},
			});
			const location = async (
				organization: number,
				status: "draft" | "active",
			) =>
				(
					await payload.create({
						collection: "locations",
						data: {
							title: `hidden-${status}`,
							status,
							organization,
							address: "-",
						},
					})
				).id;
			const hidden = [
				await location(f.orgAWest, "draft"),
				await location(archivedOrg.id, "active"),
			];
			try {
				for (const id of hidden) {
					expect(await api("GET", `/v1/locations/${id}/products`)).toEqual({
						status: 404,
						body: { error: "Location not found." },
					});
					expect(
						(await api("GET", `/v1/locations/${id}/products/tee`)).status,
					).toBe(404);
				}
			} finally {
				for (const id of hidden) {
					await payload.delete({ collection: "locations", id });
				}
				await payload.delete({
					collection: "organizations",
					id: archivedOrg.id,
				});
			}
		});

		it("only gives explain output to internal users", async () => {
			const path = `/v1/locations/${f.locA1}/products/tee?explain=true`;
			expect((await api("GET", path)).status).toBe(401);
			expect(
				(await api("GET", path, { apiKey: f.customerEast.key })).status,
			).toBe(403);

			const res = await api("GET", path, { apiKey: f.internal.key });
			expect(res.status).toBe(200);
			expect(res.body.explain.excludedSkus).toHaveLength(2);
			expect(res.body.explain.excludedSkus[0].exclusions[0]).toMatchObject({
				code: "VALUE_EXCLUDED",
				ruleId: f.westExclude,
				reason: "Secret underwriting note",
			});

			// Internal users can also see why a product is unavailable
			const mug = await api(
				"GET",
				`/v1/locations/${f.locA1}/products/mug?explain=true`,
				{ apiKey: f.internal.key },
			);
			expect(mug.status).toBe(200);
			expect(mug.body.available).toBe(false);
			expect(mug.body.explain.productExclusions[0].code).toBe("NOT_ENTITLED");

			const mugValidate = await api(
				"POST",
				`/v1/locations/${f.locA1}/products/mug/validate?explain=true`,
				{ apiKey: f.internal.key, body: { skuId: f.sku["M-RED"] } },
			);
			expect(mugValidate.status).toBe(200);
			expect(mugValidate.body.valid).toBe(false);
			expect(mugValidate.body.explain.productExclusions[0].code).toBe(
				"NOT_ENTITLED",
			);
		});

		it("validates a SKU and reports when rules changed since a quote", async () => {
			const path = `/v1/locations/${f.locA1}/products/tee/validate`;
			const ok = await api("POST", path, { body: { skuId: f.sku["M-RED"] } });
			expect(ok.status).toBe(200);
			expect(ok.body).toMatchObject({
				valid: true,
				sku: { id: f.sku["M-RED"] },
			});

			const blocked = await api("POST", path, {
				body: { skuId: f.sku["S-RED"] },
			});
			expect(blocked.body).toMatchObject({ valid: false, sku: null });
			expect(blocked.body.explain).toBeUndefined();

			expect((await api("POST", path, { body: { skuId: "1" } })).status).toBe(
				400,
			);

			const version = ok.body.availabilityVersion;
			const same = await api("POST", path, {
				body: { skuId: f.sku["M-RED"], availabilityVersion: version },
			});
			expect(same.body.availabilityChanged).toBe(false);

			await payload.update({
				collection: "availabilityRules",
				id: f.westExclude,
				data: { reason: "Updated note" },
			});
			const changed = await api("POST", path, {
				body: { skuId: f.sku["M-RED"], availabilityVersion: version },
			});
			expect(changed.body).toMatchObject({
				valid: true,
				availabilityChanged: true,
			});
		});

		it("reports catalog changes in availabilityVersion, not just rule edits", async () => {
			const path = `/v1/locations/${f.locA1}/products/tee/validate`;
			const before = await api("POST", path, {
				body: { skuId: f.sku["M-BLACK"] },
			});
			const version = before.body.availabilityVersion;

			// Archiving an option value removes SKUs without touching any rule
			await payload.update({
				collection: "productOptionValues",
				id: f.colour.RED,
				data: { status: "archived" },
			});
			try {
				const after = await api("POST", path, {
					body: { skuId: f.sku["M-RED"], availabilityVersion: version },
				});
				expect(after.body).toMatchObject({
					valid: false,
					availabilityChanged: true,
				});
			} finally {
				await payload.update({
					collection: "productOptionValues",
					id: f.colour.RED,
					data: { status: "active" },
				});
			}

			const restored = await api("POST", path, {
				body: { skuId: f.sku["M-BLACK"], availabilityVersion: version },
			});
			expect(restored.body.availabilityChanged).toBe(false);
		});

		it("marks options with a single remaining value as locked", async () => {
			const res = await api("GET", `/v1/locations/${f.locA1}/products/tee`);
			const byHandle = Object.fromEntries(
				res.body.options.map((o: { handle: string }) => [o.handle, o]),
			);
			expect(byHandle["tee-size"]).toMatchObject({
				locked: true,
				defaultValueId: f.size.M,
			});
			expect(byHandle["tee-colour"]).toMatchObject({
				locked: false,
				defaultValueId: null,
			});
		});
	});

	describe("access control", () => {
		it("customers only read their own part of the tenant tree", async () => {
			const ids = async (
				collection: "clients" | "organizations" | "locations",
			) =>
				(
					await payload.find({
						collection,
						...asCustomer(f.customerEast),
						pagination: false,
					})
				).docs.map((d) => d.id);
			expect(await ids("clients")).toEqual([f.clientA]);
			expect(await ids("organizations")).toEqual([f.orgAEast]);
			expect(await ids("locations")).toEqual([f.locA2]);
		});

		it("customers never see internal rules", async () => {
			const { docs } = await payload.find({
				collection: "availabilityRules",
				...asCustomer(f.customerEast),
			});
			expect(docs.every((doc) => doc.source === "customer")).toBe(true);
		});

		it("customer rules are forced to source=customer and narrow availability", async () => {
			const created = await payload.create({
				collection: "availabilityRules",
				...asCustomer(f.customerEast),
				data: {
					location: f.locA2,
					product: f.product,
					source: "internal",
					mode: "exclude",
					optionValues: [f.colour.RED],
					status: "active",
				},
			});
			expect(created.source).toBe("customer");

			const res = await api("GET", `/v1/locations/${f.locA2}/products/tee`);
			expect(res.body.skus).toHaveLength(2); // only black remains
			const colour = res.body.options.find(
				(o: { handle: string }) => o.handle === "tee-colour",
			);
			expect(colour.values.map((v: { id: number }) => v.id)).toEqual([
				f.colour.BLACK,
			]);

			// ...and the customer can read and remove their own rule
			const mine = await payload.find({
				collection: "availabilityRules",
				...asCustomer(f.customerEast),
			});
			expect(mine.docs.map((d) => d.id)).toContain(created.id);
			await payload.delete({
				collection: "availabilityRules",
				id: created.id,
				...asCustomer(f.customerEast),
			});
		});

		it("customers cannot write rules outside their scope", async () => {
			const attempt = (data: Record<string, unknown>) =>
				payload.create({
					collection: "availabilityRules",
					...asCustomer(f.customerEast),
					data: {
						product: f.product,
						mode: "block",
						status: "active",
						source: "customer",
						...data,
					} as never,
				});
			// Sibling organization's location, the parent client, another client
			await expect(attempt({ location: f.locA1 })).rejects.toMatchObject({
				status: 403,
			});
			await expect(attempt({ client: f.clientA })).rejects.toMatchObject({
				status: 403,
			});
			await expect(attempt({ location: f.locB1 })).rejects.toMatchObject({
				status: 403,
			});
		});

		it("customers cannot change or delete internal rules", async () => {
			await expect(
				payload.update({
					collection: "availabilityRules",
					id: f.westExclude,
					data: { mode: "block" },
					...asCustomer(f.customerEast),
				}),
			).rejects.toSatisfy(deniedOrHidden);
			await expect(
				payload.delete({
					collection: "availabilityRules",
					id: f.clientRuleA,
					...asCustomer(f.customerB1),
				}),
			).rejects.toSatisfy(deniedOrHidden);
			const rule = await payload.findByID({
				collection: "availabilityRules",
				id: f.westExclude,
			});
			expect(rule.mode).toBe("exclude");
		});

		it("customers cannot change their own role or tenant, or create users", async () => {
			const updated = await payload.update({
				collection: "users",
				id: f.customerEast.user.id,
				data: { role: "internal", organization: null, client: f.clientB },
				...asCustomer(f.customerEast),
			});
			expect(updated.role).toBe("customer");
			expect(updated.organization).toMatchObject({ id: f.orgAEast });
			expect(updated.client ?? null).toBeNull();

			await expect(
				payload.create({
					collection: "users",
					...asCustomer(f.customerEast),
					data: {
						email: "new@test.local",
						password: "pw-not-used",
						role: "internal",
					},
				}),
			).rejects.toMatchObject({ status: 403 });
		});

		it("customers cannot edit the catalog or tenants", async () => {
			await expect(
				payload.update({
					collection: "products",
					id: f.product,
					data: { title: "Hacked" },
					...asCustomer(f.customerEast),
				}),
			).rejects.toMatchObject({ status: 403 });
			await expect(
				payload.update({
					collection: "locations",
					id: f.locA2,
					data: { title: "Hacked" },
					...asCustomer(f.customerEast),
				}),
			).rejects.toMatchObject({ status: 403 });
		});

		it("new users default to customer; users from before roles count as staff", async () => {
			const fresh = await payload.create({
				collection: "users",
				data: {
					email: "fresh@test.local",
					password: "pw-not-used",
					location: f.locA1,
				},
			});
			expect(fresh.role).toBe("customer");

			// Simulate a user row that existed before the role column was added
			const legacy = await payload.create({
				collection: "users",
				data: {
					email: "legacy@test.local",
					password: "pw-not-used",
					role: "internal",
					enableAPIKey: true,
					apiKey: "key-legacy",
				},
			});
			await payload.db.updateOne({
				collection: "users",
				id: legacy.id,
				data: { role: null },
			});
			const res = await api(
				"GET",
				`/v1/locations/${f.locA1}/products/tee?explain=true`,
				{ apiKey: "key-legacy" },
			);
			expect(res.status).toBe(200);

			const saved = await payload.update({
				collection: "users",
				id: legacy.id,
				data: { email: "legacy2@test.local" },
			});
			expect(saved.role).toBe("internal");
		});

		it("the user form asks for a tenant unless the user is internal", () => {
			// A new user without a role becomes a customer and must be bound to
			// a tenant, so the tenant fields cannot wait for "Customer" to be picked.
			// On the "create first user" screen nobody is signed in: that user
			// always becomes internal, so the tenant fields stay hidden there.
			const row = Users.fields.find(
				(field): field is RowField => field.type === "row",
			);
			const condition = row?.admin?.condition;
			if (!condition) throw new Error("tenant fields have no condition");
			const shows = (data: Partial<User>, user: User | null) =>
				condition(data, data, {
					blockData: {},
					operation: "create",
					path: [],
					user: user ? { ...user, collection: "users" } : null,
				});
			expect(shows({}, f.internal.user)).toBe(true);
			expect(shows({ role: "customer" }, f.internal.user)).toBe(true);
			expect(shows({ role: "internal" }, f.internal.user)).toBe(false);
			expect(shows({}, null)).toBe(false);
			expect(shows({ role: "customer" }, null)).toBe(false);
		});

		it("the create-first-user screen does not offer a role", () => {
			// That user always becomes internal, so a role picker there would
			// offer a choice that has no effect. Signed-in users still see it.
			const role = Users.fields.find(
				(field): field is SelectField =>
					field.type === "select" && field.name === "role",
			);
			const condition = role?.admin?.condition;
			if (!condition) throw new Error("role field has no condition");
			const shows = (user: User | null) =>
				condition(
					{},
					{},
					{
						blockData: {},
						operation: "create",
						path: [],
						user: user ? { ...user, collection: "users" } : null,
					},
				);
			expect(shows(null)).toBe(false);
			expect(shows(f.internal.user)).toBe(true);
			expect(shows(f.customerEast.user)).toBe(true);
		});

		it("customer users must be bound to exactly one tenant", async () => {
			await expect(
				payload.create({
					collection: "users",
					data: {
						email: "nobody@test.local",
						password: "pw-not-used",
						role: "customer",
					},
				}),
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/must be bound/),
			});
			await expect(
				payload.create({
					collection: "users",
					data: {
						email: "two@test.local",
						password: "pw-not-used",
						role: "customer",
						client: f.clientA,
						location: f.locA1,
					},
				}),
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/exactly one/),
			});
		});

		it("prevents customer users from writing to media", async () => {
			const res = await api("POST", "/media", {
				apiKey: f.customerEast.key,
				body: { alt: "unauthorized" },
			});
			expect(res.status).toBe(403);
		});
	});

	describe("rule integrity", () => {
		it("auto-generates a human-readable label on SKUs", async () => {
			const sku = await payload.findByID({
				collection: "skus",
				id: f.sku["M-BLACK"],
				depth: 0,
			});
			// Values follow option order (size was created before colour)
			expect(sku.label).toBe("Tee — tee-m / tee-black");
		});

		it("keeps SKU labels current when a product or value is renamed", async () => {
			const label = async () =>
				(
					await payload.findByID({
						collection: "skus",
						id: f.sku["M-BLACK"],
						depth: 0,
					})
				).label;
			await payload.update({
				collection: "products",
				id: f.product,
				data: { title: "Tee Shirt" },
			});
			await payload.update({
				collection: "productOptionValues",
				id: f.colour.BLACK,
				data: { title: "Charcoal" },
			});
			try {
				expect(await label()).toBe("Tee Shirt — tee-m / Charcoal");
				// Every SKU of the product picks up the new product title
				const red = await payload.findByID({
					collection: "skus",
					id: f.sku["S-RED"],
					depth: 0,
				});
				expect(red.label).toBe("Tee Shirt — tee-s / tee-red");
			} finally {
				await payload.update({
					collection: "products",
					id: f.product,
					data: { title: "Tee" },
				});
				await payload.update({
					collection: "productOptionValues",
					id: f.colour.BLACK,
					data: { title: "tee-black" },
				});
			}
			expect(await label()).toBe("Tee — tee-m / tee-black");
		});

		it("backfills labels on SKUs that predate them", async () => {
			await payload.db.updateOne({
				collection: "skus",
				id: f.sku["S-BLACK"],
				data: { label: null },
			});
			expect(await backfillSkuLabels(payload)).toBe(1);
			const sku = await payload.findByID({
				collection: "skus",
				id: f.sku["S-BLACK"],
				depth: 0,
			});
			expect(sku.label).toBe("Tee — tee-s / tee-black");
			expect(await backfillSkuLabels(payload)).toBe(0);
		});
		it("allows one active rule per tenant, product, source and mode", async () => {
			const excludeRed = () =>
				payload.create({
					collection: "availabilityRules",
					data: {
						client: f.clientA,
						product: f.product,
						source: "internal",
						mode: "exclude",
						optionValues: [f.colour.RED],
						status: "active",
					},
				});
			const exclude = await excludeRed();
			await expect(excludeRed()).rejects.toMatchObject({ status: 409 });

			// A different mode from the same author is fine: rules combine
			const allowOnly = await payload.create({
				collection: "availabilityRules",
				data: {
					client: f.clientA,
					product: f.product,
					source: "internal",
					mode: "allowOnly",
					optionValues: [f.size.M],
					status: "active",
				},
			});
			const res = await api("GET", `/v1/locations/${f.locA2}/products/tee`);
			expect(res.body.skus).toHaveLength(1); // Medium, black only
			await payload.delete({ collection: "availabilityRules", id: exclude.id });
			await payload.delete({
				collection: "availabilityRules",
				id: allowOnly.id,
			});

			// A draft does not count, and neither does the other source
			await payload.create({
				collection: "availabilityRules",
				data: {
					client: f.clientA,
					product: f.product,
					source: "internal",
					mode: "block",
					status: "draft",
				},
			});
			const customerExclude = await payload.create({
				collection: "availabilityRules",
				data: {
					client: f.clientA,
					product: f.product,
					source: "customer",
					mode: "exclude",
					optionValues: [f.colour.RED],
					status: "active",
				},
			});
			await payload.delete({
				collection: "availabilityRules",
				id: customerExclude.id,
			});
		});

		it("has no allowAll mode: rules only narrow, grants allow", async () => {
			await expect(
				payload.create({
					collection: "availabilityRules",
					data: {
						client: f.clientA,
						product: f.product,
						source: "internal",
						mode: "allowAll",
						status: "active",
					} as never,
				}),
			).rejects.toMatchObject({ status: 400 });
		});

		it("the database rejects concurrent duplicates", async () => {
			const make = () =>
				payload.create({
					collection: "availabilityRules",
					data: {
						location: f.locA1,
						product: f.product,
						source: "internal",
						mode: "block",
						status: "active",
					},
				});
			const results = await Promise.allSettled([make(), make(), make()]);
			const created = results.flatMap((r) =>
				r.status === "fulfilled" ? [r.value.id] : [],
			);
			expect(created).toHaveLength(1);
			await payload.delete({ collection: "availabilityRules", id: created[0] });
		});

		it("reports a duplicate that slips past the check as 409 over REST", async () => {
			const create = () =>
				api("POST", "/availabilityRules", {
					apiKey: f.internal.key,
					body: {
						organization: f.orgAEast,
						product: f.product,
						source: "internal",
						mode: "block",
						status: "active",
					},
				});
			const responses = await Promise.all([create(), create(), create()]);
			const statuses = responses.map((r) => r.status);
			expect(statuses.filter((s) => s === 201)).toHaveLength(1);
			expect(statuses.filter((s) => s !== 201)).toEqual([409, 409]);
			const winner = responses.find((r) => r.status === 201);
			await payload.delete({
				collection: "availabilityRules",
				id: winner?.body.doc.id,
			});
		});

		it("recognises the database's unique-key error", () => {
			const dbError = new ValidationError({
				collection: "availabilityRules",
				errors: [{ message: "Value must be unique", path: "uniqueKey" }],
			});
			expect(isDuplicateRuleError(dbError)).toBe(true);
			const other = new ValidationError({
				collection: "availabilityRules",
				errors: [{ message: "Value must be unique", path: "title" }],
			});
			expect(isDuplicateRuleError(other)).toBe(false);
			expect(isDuplicateRuleError(new Error("boom"))).toBe(false);
		});

		it("rejects selections from another product and empty selections", async () => {
			const base = {
				location: f.locA2,
				product: f.product,
				source: "internal" as const,
				status: "active" as const,
			};
			await expect(
				payload.create({
					collection: "availabilityRules",
					data: { ...base, mode: "exclude", optionValues: [f.otherValue] },
				}),
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/do not belong/),
			});
			await expect(
				payload.create({
					collection: "availabilityRules",
					data: { ...base, mode: "allowOnly" },
				}),
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/needs at least one/),
			});
			await expect(
				payload.create({
					collection: "availabilityRules",
					data: { ...base, organization: f.orgAEast, mode: "block" },
				}),
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/exactly one/),
			});
		});
	});

	describe("admin panel tables and pickers", () => {
		it("related-records tables show only plain columns that exist", () => {
			// Payload fills only the first row of a relationship column in these
			// tables ("<No Product>" below it), so none may show one.
			let tables = 0;
			for (const { config: collection } of Object.values(payload.collections)) {
				for (const field of collection.flattenedFields) {
					if (field.type !== "join" || typeof field.collection !== "string") {
						continue;
					}
					const target = payload.collections[field.collection].config;
					const columns =
						field.admin?.defaultColumns ?? target.admin.defaultColumns;
					const table = `${collection.slug}.${field.name}`;
					expect(columns, table).toBeDefined();
					for (const column of columns ?? []) {
						const shown = target.flattenedFields.find((f) => f.name === column);
						expect(shown, `${table}: ${column}`).toBeDefined();
						expect(
							["relationship", "upload", "join"],
							`${table}: ${column}`,
						).not.toContain(shown?.type);
					}
					tables++;
				}
			}
			expect(tables).toBeGreaterThanOrEqual(10);
		});

		it("the SKU form offers only the chosen product's option values", async () => {
			const field = payload.collections.skus.config.flattenedFields.find(
				(f) => f.name === "productOptionValues",
			);
			const filter =
				field?.type === "relationship" ? field.filterOptions : undefined;
			if (typeof filter !== "function") {
				throw new Error("the SKU values picker has no filterOptions");
			}
			type FilterArgs = Parameters<typeof filter>[0];
			const where = await filter({
				data: { product: f.product },
			} as unknown as FilterArgs);
			const { docs } = await payload.find({
				collection: "productOptionValues",
				where: where as Where,
				pagination: false,
				depth: 0,
			});
			const offered = docs.map((doc) => doc.id);
			expect(offered).toEqual(
				expect.arrayContaining([
					f.size.S,
					f.size.M,
					f.colour.BLACK,
					f.colour.RED,
				]),
			);
			expect(offered).not.toContain(f.otherValue);
			// Before a product is picked, every value is offered.
			expect(await filter({ data: {} } as unknown as FilterArgs)).toBe(true);
		});
	});

	describe("catalog integrity", () => {
		// A separate client and product so these tests cannot affect the others
		const c = {} as {
			location: number;
			cap: number;
			colourOpt: number;
			sizeOpt: number;
			client: number;
			black: number;
			red: number;
			blue: number;
			one: number;
			skuBlack: number;
			skuRed: number;
			skuBlue: number;
			allowBlack: number;
			grant: number;
		};

		beforeAll(async () => {
			const create = payload.create.bind(payload);
			const client = await create({
				collection: "clients",
				data: {
					handle: "client-c",
					title: "client-c",
					status: "active",
					legal_name: "c",
					legal_address: "-",
				},
			});
			c.client = client.id;
			const org = await create({
				collection: "organizations",
				data: {
					handle: "c-main",
					title: "c-main",
					status: "active",
					client: client.id,
				},
			});
			c.location = (
				await create({
					collection: "locations",
					data: {
						title: "C1",
						status: "active",
						organization: org.id,
						address: "-",
					},
				})
			).id;
			c.cap = (
				await create({
					collection: "products",
					data: {
						handle: "cap",
						title: "Cap",
						status: "active",
						attributes: {},
					},
				})
			).id;
			c.colourOpt = (
				await create({
					collection: "productOptions",
					data: {
						handle: "cap-colour",
						title: "Colour",
						status: "active",
						product: c.cap,
					},
				})
			).id;
			c.sizeOpt = (
				await create({
					collection: "productOptions",
					data: {
						handle: "cap-size",
						title: "Size",
						status: "active",
						product: c.cap,
					},
				})
			).id;
			const sizeOpt = c.sizeOpt;
			const value = async (handle: string, productOption: number) =>
				(
					await create({
						collection: "productOptionValues",
						data: { handle, title: handle, status: "active", productOption },
					})
				).id;
			c.black = await value("cap-black", c.colourOpt);
			c.red = await value("cap-red", c.colourOpt);
			c.blue = await value("cap-blue", c.colourOpt);
			c.one = await value("cap-one", sizeOpt);
			const sku = async (colour: number) =>
				(
					await create({
						collection: "skus",
						data: { product: c.cap, productOptionValues: [colour, c.one] },
					})
				).id;
			c.skuBlack = await sku(c.black);
			c.skuRed = await sku(c.red);
			c.skuBlue = await sku(c.blue);
			c.grant = (
				await create({
					collection: "catalogGrants",
					data: { client: client.id, product: c.cap, status: "active" },
				})
			).id;
			c.allowBlack = (
				await create({
					collection: "availabilityRules",
					data: {
						client: client.id,
						product: c.cap,
						source: "internal",
						mode: "allowOnly",
						optionValues: [c.black],
						status: "active",
					},
				})
			).id;
		});

		const capSkus = async () =>
			(
				await api("GET", `/v1/locations/${c.location}/products/cap`)
			).body.skus?.map((s: { id: number }) => s.id) ?? [];

		it("customers cannot read rule history", async () => {
			await expect(
				payload.findVersions({
					collection: "availabilityRules",
					...asCustomer(f.customerEast),
				}),
			).rejects.toMatchObject({ status: 403 });
			const res = await api("GET", "/availabilityRules/versions", {
				apiKey: f.customerEast.key,
			});
			expect(res.status).toBe(403);
			// Staff still can
			const staff = await api("GET", "/availabilityRules/versions", {
				apiKey: f.internal.key,
			});
			expect(staff.status).toBe(200);
			expect(staff.body.totalDocs).toBeGreaterThan(0);
		});

		it("a value or SKU used by a live rule cannot be deleted", async () => {
			expect(await capSkus()).toEqual([c.skuBlack]);
			await expect(
				payload.delete({ collection: "productOptionValues", id: c.black }),
			).rejects.toMatchObject({
				status: 409,
				message: expect.stringMatching(/rule/),
			});

			const allowSku = await payload.create({
				collection: "availabilityRules",
				data: {
					location: c.location,
					product: c.cap,
					source: "internal",
					mode: "allowOnly",
					skus: [c.skuBlack],
					status: "active",
				},
			});
			await expect(
				payload.delete({ collection: "skus", id: c.skuBlack }),
			).rejects.toMatchObject({
				status: 409,
				message: expect.stringMatching(/rule/),
			});
			await expect(
				payload.update({
					collection: "skus",
					id: c.skuBlack,
					data: { product: f.other, productOptionValues: [f.otherValue] },
				}),
			).rejects.toMatchObject({
				status: 409,
				message: expect.stringMatching(/rule/),
			});
			await payload.update({
				collection: "availabilityRules",
				id: allowSku.id,
				data: { status: "archived" },
			});

			// The allowlist still holds
			expect(await capSkus()).toEqual([c.skuBlack]);
		});

		it("a value used by a SKU cannot be deleted", async () => {
			await expect(
				payload.delete({ collection: "productOptionValues", id: c.blue }),
			).rejects.toMatchObject({
				status: 409,
				message: expect.stringMatching(/SKU/),
			});
		});

		it("SKUs need exactly one value for each of the product's options", async () => {
			const make = (productOptionValues: number[]) =>
				payload.create({
					collection: "skus",
					data: { product: c.cap, productOptionValues },
				});
			await expect(make([c.black, c.red, c.one])).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/more than one value/),
			});
			await expect(make([c.black])).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/no value for/),
			});
			await expect(make([c.black, f.size.M])).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(/belong/),
			});
			await expect(
				payload.update({
					collection: "skus",
					id: c.skuRed,
					data: { productOptionValues: [c.black, c.red, c.one] },
				}),
			).rejects.toMatchObject({ status: 400 });
		});

		it("an older malformed SKU never sells, and does not block renames", async () => {
			// Simulate a SKU saved before validation existed: two colours
			const green = await payload.create({
				collection: "productOptionValues",
				data: {
					handle: "cap-green",
					title: "cap-green",
					status: "active",
					productOption: c.colourOpt,
				},
			});
			const legacy = await payload.create({
				collection: "skus",
				data: { product: c.cap, productOptionValues: [green.id, c.one] },
			});
			await payload.db.updateOne({
				collection: "skus",
				id: legacy.id,
				data: { productOptionValues: [c.black, c.red, c.one] },
			});
			expect(await capSkus()).toEqual([c.skuBlack]);

			// Renaming the product re-saves every SKU's label without tripping
			// over the malformed one
			await payload.update({
				collection: "products",
				id: c.cap,
				data: { title: "Cap 2" },
			});
			const relabelled = await payload.findByID({
				collection: "skus",
				id: c.skuBlack,
				depth: 0,
			});
			expect(relabelled.label).toBe("Cap 2 — cap-black / cap-one");
			// The malformed SKU's own label is refreshed too
			const legacyAfter = await payload.findByID({
				collection: "skus",
				id: legacy.id,
				depth: 0,
			});
			expect(legacyAfter.label).toMatch(/^Cap 2 — /);
		});

		it("options and values in use cannot be deleted or moved", async () => {
			await expect(
				payload.delete({ collection: "productOptions", id: c.colourOpt }),
			).rejects.toMatchObject({ status: 409 });
			// Move a value to another option, or an option to another product
			await expect(
				payload.update({
					collection: "productOptionValues",
					id: c.black,
					data: { productOption: c.sizeOpt },
				}),
			).rejects.toMatchObject({ status: 409 });
			await expect(
				payload.update({
					collection: "productOptions",
					id: c.colourOpt,
					data: { product: f.other },
				}),
			).rejects.toMatchObject({ status: 409 });
			// Unused ones still can be
			const spare = await payload.create({
				collection: "productOptions",
				data: {
					handle: "cap-spare",
					title: "Spare",
					status: "draft",
					product: c.cap,
				},
			});
			await payload.update({
				collection: "productOptions",
				id: spare.id,
				data: { product: f.other },
			});
			await payload.delete({ collection: "productOptions", id: spare.id });
			expect(await capSkus()).toEqual([c.skuBlack]);
		});

		it("a new option starts as draft, so it does not take the product offline", async () => {
			const before = await capSkus();
			expect(before.length).toBeGreaterThan(0);
			const material = await payload.create({
				collection: "productOptions",
				// No status: the default applies
				data: {
					handle: "cap-material",
					title: "Material",
					product: c.cap,
				} as never,
			});
			expect(material.status).toBe("draft");
			expect(await capSkus()).toEqual(before);
			// Activating it before the SKUs have a material is what would
			await payload.update({
				collection: "productOptions",
				id: material.id,
				data: { status: "active" },
			});
			expect(await capSkus()).toEqual([]);
			await payload.delete({ collection: "productOptions", id: material.id });
			expect(await capSkus()).toEqual(before);
		});

		it("rejects a second SKU with the same combination", async () => {
			await expect(
				payload.create({
					collection: "skus",
					data: { product: c.cap, productOptionValues: [c.one, c.black] },
				}),
			).rejects.toMatchObject({ status: 409 });
		});

		it("an update that leaves the values alone cannot clear or change the SKU's key", async () => {
			const key = async () =>
				(
					await payload.findByID({
						collection: "skus",
						id: c.skuBlack,
						depth: 0,
					})
				).combinationKey;
			const before = await key();
			expect(before).toBeTruthy();
			for (const combinationKey of [null, "tampered"]) {
				await api("PATCH", `/skus/${c.skuBlack}`, {
					apiKey: f.internal.key,
					body: { combinationKey },
				});
				expect(await key()).toBe(before);
			}
			// So the same combination is still refused
			await expect(
				payload.create({
					collection: "skus",
					data: { product: c.cap, productOptionValues: [c.black, c.one] },
				}),
			).rejects.toMatchObject({ status: 409 });
		});

		it("customers only see catalog entries their client is entitled to", async () => {
			const titles = async (who: { user: User }) =>
				(
					await payload.find({
						collection: "products",
						...asCustomer(who),
						pagination: false,
					})
				).docs
					.map((d) => d.handle)
					.sort();
			// Client B is entitled to the tee only; client A likewise
			expect(await titles(f.customerB1)).toEqual(["tee"]);
			expect(await titles(f.customerEast)).toEqual(["tee"]);
			const capSkusSeen = await payload.find({
				collection: "skus",
				where: { product: { equals: c.cap } },
				...asCustomer(f.customerB1),
			});
			expect(capSkusSeen.totalDocs).toBe(0);
			const capValues = await payload.find({
				collection: "productOptionValues",
				where: { productOption: { equals: c.colourOpt } },
				...asCustomer(f.customerB1),
			});
			expect(capValues.totalDocs).toBe(0);
			// Staff see everything
			const all = await api("GET", "/products?limit=100", {
				apiKey: f.internal.key,
			});
			expect(
				all.body.docs.map((d: { handle: string }) => d.handle).sort(),
			).toEqual(["cap", "mug", "tee"]);
		});

		it("keeps rule and grant labels current when a tenant or product is renamed", async () => {
			const grantLabel = async () =>
				(
					await payload.findByID({
						collection: "catalogGrants",
						id: c.grant,
						depth: 0,
					})
				).label;
			// An earlier test may already have renamed the cap
			expect(await grantLabel()).toMatch(/^client-c → Cap/);
			const label = async () =>
				(
					await payload.findByID({
						collection: "availabilityRules",
						id: c.allowBlack,
						depth: 0,
					})
				).label;
			const version = async () =>
				(await api("GET", `/v1/locations/${c.location}/products/cap`)).body
					.availabilityVersion;
			const versionBefore = await version();
			expect(versionBefore).toEqual(expect.any(String));
			const before = await label();
			await payload.update({
				collection: "clients",
				id: c.client,
				data: { title: "Client C Renamed" },
			});
			await payload.update({
				collection: "products",
				id: c.cap,
				data: { title: "Cap Renamed" },
			});
			expect(await label()).toBe(
				"Client C Renamed → Cap Renamed (internal, allowOnly)",
			);
			expect(before).not.toBe(await label());
			expect(await grantLabel()).toBe("Client C Renamed → Cap Renamed");
			// The rename does not add rule or grant history
			const history = await payload.findVersions({
				collection: "availabilityRules",
				where: { parent: { equals: c.allowBlack } },
			});
			expect(history.totalDocs).toBe(1);
			const grantHistory = await payload.findVersions({
				collection: "catalogGrants",
				where: { parent: { equals: c.grant } },
			});
			expect(grantHistory.totalDocs).toBe(1);
			// Renames do not change availability, so quotes stay valid
			expect(await version()).toBe(versionBefore);
		});
	});

	describe("customer entitlement", () => {
		// Client D, entitled to the tee, with a customer at its only location
		const d = {} as {
			client: number;
			location: number;
			entitlement: number;
			customer: { user: User; key: string };
		};

		beforeAll(async () => {
			const create = payload.create.bind(payload);
			d.client = (
				await create({
					collection: "clients",
					data: {
						handle: "client-d",
						title: "client-d",
						status: "active",
						legal_name: "d",
						legal_address: "-",
					},
				})
			).id;
			const org = await create({
				collection: "organizations",
				data: {
					handle: "d-main",
					title: "d-main",
					status: "active",
					client: d.client,
				},
			});
			d.location = (
				await create({
					collection: "locations",
					data: {
						title: "D1",
						status: "active",
						organization: org.id,
						address: "-",
					},
				})
			).id;
			d.entitlement = (
				await create({
					collection: "catalogGrants",
					data: { client: d.client, product: f.product, status: "active" },
				})
			).id;
			const doc = await create({
				collection: "users",
				data: {
					email: "d1@test.local",
					password: "pw-not-used",
					enableAPIKey: true,
					apiKey: "key-d1",
					role: "customer",
					location: d.location,
				},
			});
			d.customer = {
				user: { ...doc, collection: "users" } as User,
				key: "key-d1",
			};
		});

		// With nothing left to read, Payload refuses the list (403) rather
		// than returning it empty; both mean "sees nothing".
		const seen = async (collection: "products" | "availabilityRules") => {
			try {
				const { docs } = await payload.find({
					collection,
					...asCustomer(d.customer),
					pagination: false,
					depth: 0,
				});
				return docs.map((doc) => ("handle" in doc ? doc.handle : doc.id));
			} catch (error) {
				if ((error as { status?: number }).status === 403) return [];
				throw error;
			}
		};
		const productsSeen = () => seen("products");
		const rulesSeen = () => seen("availabilityRules");

		it("customers cannot write rules for products their client is not entitled to", async () => {
			const attempt = (product: number) =>
				api("POST", "/availabilityRules", {
					apiKey: d.customer.key,
					body: { location: d.location, product, mode: "block" },
				});
			const hidden = await attempt(f.other);
			expect(hidden.status).toBe(403);
			expect(JSON.stringify(hidden.body)).not.toContain("Mug");

			const own = await attempt(f.product);
			expect(own.status).toBe(201);
			// Nor move an existing rule onto a product they cannot see
			const moved = await payload
				.update({
					collection: "availabilityRules",
					id: own.body.doc.id,
					data: { product: f.other },
					...asCustomer(d.customer),
				})
				.catch((error) => error);
			expect(moved.status).toBe(403);
			await payload.delete({
				collection: "availabilityRules",
				id: own.body.doc.id,
			});
		});

		it("a client block or a revoked entitlement hides the product and the customer's rules for it", async () => {
			const own = await payload.create({
				collection: "availabilityRules",
				data: {
					location: d.location,
					product: f.product,
					mode: "block",
				} as never,
				...asCustomer(d.customer),
			});
			expect(await productsSeen()).toEqual(["tee"]);
			expect(await rulesSeen()).toEqual([own.id]);

			// An internal client block alongside the entitlement wins
			const block = await payload.create({
				collection: "availabilityRules",
				data: {
					client: d.client,
					product: f.product,
					source: "internal",
					status: "active",
					mode: "block",
				},
			});
			expect(await productsSeen()).toEqual([]);
			expect(await rulesSeen()).toEqual([]);
			await payload.delete({ collection: "availabilityRules", id: block.id });
			expect(await rulesSeen()).toEqual([own.id]);

			// Revoking the entitlement hides them too
			await payload.update({
				collection: "catalogGrants",
				id: d.entitlement,
				data: { status: "archived" },
			});
			expect(await productsSeen()).toEqual([]);
			expect(await rulesSeen()).toEqual([]);
		});
	});

	describe("location lookup", () => {
		it("reports a missing location as null, and lets database errors through", async () => {
			expect(await loadTenant(payload, 987654)).toBeNull();
			const spy = vi
				.spyOn(payload.db, "findOne")
				.mockRejectedValueOnce(new Error("database unavailable"));
			try {
				await expect(loadTenant(payload, f.locA1)).rejects.toThrow(
					"database unavailable",
				);
			} finally {
				spy.mockRestore();
			}
		});
	});

	describe("deleting products and tenants", () => {
		it("refuses while anything still points at them, and says what", async () => {
			const create = payload.create.bind(payload);
			const client = await create({
				collection: "clients",
				data: {
					handle: "client-e",
					title: "client-e",
					status: "active",
					legal_name: "e",
					legal_address: "-",
				},
			});
			const org = await create({
				collection: "organizations",
				data: {
					handle: "e-main",
					title: "e-main",
					status: "active",
					client: client.id,
				},
			});
			const location = await create({
				collection: "locations",
				data: {
					title: "E1",
					status: "active",
					organization: org.id,
					address: "-",
				},
			});
			const scarf = await create({
				collection: "products",
				data: {
					handle: "scarf",
					title: "Scarf",
					status: "active",
					attributes: {},
				},
			});
			const clientRule = await create({
				collection: "availabilityRules",
				data: {
					client: client.id,
					product: scarf.id,
					source: "internal",
					status: "active",
					mode: "block",
				},
			});
			// Archived rules count too: deleting would leave them without a tenant
			const archived = await create({
				collection: "availabilityRules",
				data: {
					location: location.id,
					product: scarf.id,
					source: "internal",
					status: "archived",
					mode: "block",
				},
			});
			const user = await create({
				collection: "users",
				data: {
					email: "e1@test.local",
					password: "pw-not-used",
					role: "customer",
					location: location.id,
				},
			});

			const refused = async (
				collection: "products" | "clients" | "organizations" | "locations",
				id: number,
				mentions: string[],
			) => {
				const error = await payload
					.delete({ collection, id })
					.then(() => null)
					.catch((e) => e);
				expect(error?.status).toBe(409);
				for (const word of mentions) expect(error.message).toContain(word);
			};
			await refused("products", scarf.id, ["2 availability rule(s)"]);
			await refused("clients", client.id, ["1 organization(s)", "rule"]);
			await refused("organizations", org.id, ["1 location(s)"]);
			await refused("locations", location.id, ["rule", "1 user(s)"]);
			// Over REST too, as a 409 rather than a database error
			const rest = await api("DELETE", `/products/${scarf.id}`, {
				apiKey: f.internal.key,
			});
			expect(rest.status).toBe(409);

			// Once nothing points at them, they can be deleted, bottom up
			await payload.delete({ collection: "users", id: user.id });
			await payload.delete({
				collection: "availabilityRules",
				id: archived.id,
			});
			await payload.delete({ collection: "locations", id: location.id });
			await payload.delete({ collection: "organizations", id: org.id });
			await payload.delete({
				collection: "availabilityRules",
				id: clientRule.id,
			});
			await payload.delete({ collection: "clients", id: client.id });
			await payload.delete({ collection: "products", id: scarf.id });
		});
	});
});
