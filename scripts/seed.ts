// scripts/seed.ts
import { getPayload, type Where } from "payload";
import config from "../src/payload.config.js";
import "dotenv/config";

/**
 * Seed data below mirrors the sample records in example.db (clients,
 * organizations, locations, products, productOptions, productOptionValues,
 * skus), plus LocationSkus bridge rows. Every step is find-before-create, so
 * re-running the seed never duplicates records. An admin user is created only
 * when ADMIN_EMAIL and ADMIN_PASSWORD are set in the environment.
 */

const clientsData = [
	{
		handle: "maple-birch",
		title: "Maple & Birch",
		status: "active",
		legal_name: "Maple & Birch Trading Co.",
		legal_address: "123 Maple Ave, Birch, ON, Canada",
	},
	{
		handle: "harbor",
		title: "Harbour St Outfitters",
		status: "active",
		legal_name: "Harbour Street Outfitters Inc.",
		legal_address: "111 Harbour St, Townsville, BC, Canada",
	},
] as const;

const organizationsData = [
	{
		handle: "maple-birch-ca",
		title: "Maple & Birch - Canada Wide",
		status: "active",
		clientHandle: "maple-birch",
	},
	{
		handle: "harbour-st-west",
		title: "Harbour St - Canada West",
		status: "active",
		clientHandle: "harbor",
	},
	{
		handle: "harbour-st-east",
		title: "Harbour St - Canada East",
		status: "active",
		clientHandle: "harbor",
	},
] as const;

const locationsData = [
	{
		title: "Maple & Birch - Flagship Store",
		status: "active",
		organizationHandle: "maple-birch-ca",
		address: "123 Maple St, Birch, ON, Canada",
	},
	{
		title: "Maple & Birch - Outlet Store 1",
		status: "active",
		organizationHandle: "maple-birch-ca",
		address: "312 Outlet Dr, Vaughan, ON, Canada",
	},
	{
		title: "Harbour St - Vancouver Mall",
		status: "active",
		organizationHandle: "harbour-st-west",
		address: "2 Mall St, Vancouver, BC, Canada",
	},
	{
		title: "Harbour St - Outlet Store",
		status: "active",
		organizationHandle: "harbour-st-east",
		address: "312 Outlet Dr, Vaughan, ON, Canada",
	},
] as const;

const productsData = [
	{
		handle: "moose-tshirt",
		title: "Moose T-Shirt",
		status: "active",
		attributes: {},
	},
] as const;

const productOptionsData = [
	{
		handle: "moose-tshirt-colour",
		title: "Colour",
		status: "active",
		productHandle: "moose-tshirt",
	},
	{
		handle: "moose-tshirt-style",
		title: "Style",
		status: "active",
		productHandle: "moose-tshirt",
	},
	{
		handle: "moose-tshirt-size",
		title: "Size",
		status: "active",
		productHandle: "moose-tshirt",
	},
] as const;

const productOptionValuesData = [
	{
		handle: "moose-tshirt-size-s",
		title: "Small",
		status: "active",
		optionHandle: "moose-tshirt-size",
	},
	{
		handle: "moose-tshirt-size-m",
		title: "Medium",
		status: "active",
		optionHandle: "moose-tshirt-size",
	},
	{
		handle: "moose-tshirt-size-l",
		title: "Large",
		status: "active",
		optionHandle: "moose-tshirt-size",
	},
	{
		handle: "moose-tshirt-style-flat",
		title: "Flat",
		status: "active",
		optionHandle: "moose-tshirt-style",
	},
	{
		handle: "moose-tshirt-colour-black",
		title: "Black",
		status: "active",
		optionHandle: "moose-tshirt-colour",
	},
	{
		handle: "moose-tshirt-colour-red",
		title: "Red",
		status: "active",
		optionHandle: "moose-tshirt-colour",
	},
	{
		handle: "moose-tshirt-style-babydoll",
		title: "Babydoll",
		status: "active",
		optionHandle: "moose-tshirt-style",
	},
] as const;

const skusData = [
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-s",
			"moose-tshirt-style-flat",
			"moose-tshirt-colour-black",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-m",
			"moose-tshirt-style-flat",
			"moose-tshirt-colour-black",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-l",
			"moose-tshirt-style-flat",
			"moose-tshirt-colour-black",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-s",
			"moose-tshirt-style-flat",
			"moose-tshirt-colour-red",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-m",
			"moose-tshirt-style-flat",
			"moose-tshirt-colour-red",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-l",
			"moose-tshirt-style-flat",
			"moose-tshirt-colour-red",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-s",
			"moose-tshirt-style-babydoll",
			"moose-tshirt-colour-black",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-m",
			"moose-tshirt-style-babydoll",
			"moose-tshirt-colour-black",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-l",
			"moose-tshirt-style-babydoll",
			"moose-tshirt-colour-black",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-s",
			"moose-tshirt-style-babydoll",
			"moose-tshirt-colour-red",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-m",
			"moose-tshirt-style-babydoll",
			"moose-tshirt-colour-red",
		],
	},
	{
		productHandle: "moose-tshirt",
		optionValueHandles: [
			"moose-tshirt-size-l",
			"moose-tshirt-style-babydoll",
			"moose-tshirt-colour-red",
		],
	},
] as const;

/**
 * Which SKUs each location carries, expressed as option value handles. A SKU is
 * assigned when it contains every handle in `requireAll` and, for each group in
 * `requireOneOf`, at least one handle from that group. `null` = no SKUs.
 */
const locationSkuAssignments: Record<
	string,
	{
		requireAll?: readonly string[];
		requireOneOf?: readonly (readonly string[])[];
	} | null
> = {
	// Everything.
	"Maple & Birch - Flagship Store": {},
	// Black, flat tees only -> Colour and Style options collapse to one value.
	"Maple & Birch - Outlet Store 1": {
		requireAll: ["moose-tshirt-colour-black", "moose-tshirt-style-flat"],
	},
	// Red tees in M/L only -> no Black colour, no Small size.
	"Harbour St - Vancouver Mall": {
		requireAll: ["moose-tshirt-colour-red"],
		requireOneOf: [["moose-tshirt-size-m", "moose-tshirt-size-l"]],
	},
	// Nothing assigned -> empty catalog.
	"Harbour St - Outlet Store": null,
};

const idOf = (value: unknown): number =>
	(typeof value === "object" && value !== null
		? (value as { id: number }).id
		: value) as number;

async function seed(): Promise<void> {
	const payload = await getPayload({ config });

	const summary: Record<string, { created: number; existing: number }> = {};
	const track = (name: string, created: boolean) => {
		summary[name] ??= { created: 0, existing: 0 };
		summary[name][created ? "created" : "existing"]++;
	};

	// Generic find-before-create. Returns the record's numeric id.
	async function findOrCreate(
		collection:
			| "clients"
			| "organizations"
			| "locations"
			| "products"
			| "productOptions"
			| "productOptionValues",
		where: Where,
		data: Record<string, unknown>,
	): Promise<number> {
		const found = await payload.find({
			collection,
			where,
			depth: 0,
			limit: 1,
			pagination: false,
		});
		if (found.docs[0]) {
			track(collection, false);
			return found.docs[0].id;
		}
		// biome-ignore lint/suspicious/noExplicitAny: data shape is validated by Payload
		const doc = await payload.create({ collection, data: data as any });
		track(collection, true);
		return doc.id;
	}

	// Clients
	const clientIdByHandle = new Map<string, number>();
	for (const client of clientsData) {
		const clientId = await findOrCreate(
			"clients",
			{ handle: { equals: client.handle } },
			client,
		);
		clientIdByHandle.set(client.handle, clientId);
	}

	// Organizations
	const organizationIdByHandle = new Map<string, number>();
	for (const organization of organizationsData) {
		const { handle, title, status, clientHandle } = organization;
		const clientId = clientIdByHandle.get(clientHandle);
		if (!clientId) throw new Error(`Unknown client handle: ${clientHandle}`);
		const organizationId = await findOrCreate(
			"organizations",
			{ handle: { equals: handle } },
			{ handle, title, status, client: clientId },
		);
		organizationIdByHandle.set(handle, organizationId);
	}

	// Locations (no handle field: identify by organization + title)
	const locationIdByTitle = new Map<string, number>();
	for (const location of locationsData) {
		const { title, status, organizationHandle, address } = location;
		const organizationId = organizationIdByHandle.get(organizationHandle);
		if (!organizationId) {
			throw new Error(`Unknown organization handle: ${organizationHandle}`);
		}
		const locationId = await findOrCreate(
			"locations",
			{
				and: [
					{ title: { equals: title } },
					{ organization: { equals: organizationId } },
				],
			},
			{ title, status, organization: organizationId, address },
		);
		locationIdByTitle.set(title, locationId);
	}

	// Products
	const productIdByHandle = new Map<string, number>();
	for (const product of productsData) {
		const productId = await findOrCreate(
			"products",
			{ handle: { equals: product.handle } },
			product,
		);
		productIdByHandle.set(product.handle, productId);
	}

	// Product options
	const productOptionIdByHandle = new Map<string, number>();
	for (const productOption of productOptionsData) {
		const { handle, title, status, productHandle } = productOption;
		const productId = productIdByHandle.get(productHandle);
		if (!productId) throw new Error(`Unknown product handle: ${productHandle}`);
		const optionId = await findOrCreate(
			"productOptions",
			{ handle: { equals: handle } },
			{ handle, title, status, product: productId },
		);
		productOptionIdByHandle.set(handle, optionId);
	}

	// Product option values
	const optionValueIdByHandle = new Map<string, number>();
	for (const productOptionValue of productOptionValuesData) {
		const { handle, title, status, optionHandle } = productOptionValue;
		const optionId = productOptionIdByHandle.get(optionHandle);
		if (!optionId) {
			throw new Error(`Unknown product option handle: ${optionHandle}`);
		}
		const optionValueId = await findOrCreate(
			"productOptionValues",
			{ handle: { equals: handle } },
			{ handle, title, status, productOption: optionId },
		);
		optionValueIdByHandle.set(handle, optionValueId);
	}

	// SKUs (no natural key: identify by product + exact set of option values)
	const skuEntries: { skuId: number; optionValueHandles: readonly string[] }[] =
		[];
	for (const sku of skusData) {
		const productId = productIdByHandle.get(sku.productHandle);
		if (!productId) {
			throw new Error(`Unknown product handle: ${sku.productHandle}`);
		}
		const optionValueIds = sku.optionValueHandles.map((handle) => {
			const optionValueId = optionValueIdByHandle.get(handle);
			if (!optionValueId) {
				throw new Error(`Unknown product option value handle: ${handle}`);
			}
			return optionValueId;
		});
		const wanted = [...optionValueIds].sort((a, b) => a - b).join(",");

		const productSkus = await payload.find({
			collection: "skus",
			where: { product: { equals: productId } },
			depth: 0,
			pagination: false,
		});
		const match = productSkus.docs.find(
			(existing) =>
				(existing.productOptionValues ?? [])
					.map(idOf)
					.sort((a, b) => a - b)
					.join(",") === wanted,
		);
		if (match) {
			track("skus", false);
			skuEntries.push({
				skuId: match.id,
				optionValueHandles: sku.optionValueHandles,
			});
		} else {
			const created = await payload.create({
				collection: "skus",
				data: { product: productId, productOptionValues: optionValueIds },
			});
			track("skus", true);
			skuEntries.push({
				skuId: created.id,
				optionValueHandles: sku.optionValueHandles,
			});
		}
	}

	// LocationSkus bridge rows (unique on location + sku)
	const locationSkuCounts: Record<string, number> = {};
	for (const [locationTitle, rule] of Object.entries(locationSkuAssignments)) {
		const locationId = locationIdByTitle.get(locationTitle);
		if (!locationId) throw new Error(`Unknown location: ${locationTitle}`);
		locationSkuCounts[locationTitle] = 0;
		if (rule === null) continue;

		for (const { skuId, optionValueHandles } of skuEntries) {
			const hasAll = (rule.requireAll ?? []).every((handle) =>
				optionValueHandles.includes(handle),
			);
			const hasOneOfEach = (rule.requireOneOf ?? []).every((group) =>
				group.some((handle) => optionValueHandles.includes(handle)),
			);
			if (!hasAll || !hasOneOfEach) continue;

			const existing = await payload.find({
				collection: "locationSkus",
				where: {
					and: [
						{ location: { equals: locationId } },
						{ sku: { equals: skuId } },
					],
				},
				depth: 0,
				limit: 1,
				pagination: false,
			});
			if (existing.docs[0]) {
				track("locationSkus", false);
			} else {
				await payload.create({
					collection: "locationSkus",
					data: { location: locationId, sku: skuId, status: "active" },
				});
				track("locationSkus", true);
			}
			locationSkuCounts[locationTitle]++;
		}
	}

	// Optional local admin user, credentials strictly from the environment.
	const adminEmail = process.env.ADMIN_EMAIL;
	const adminPassword = process.env.ADMIN_PASSWORD;
	if (adminEmail && adminPassword) {
		const existingUsers = await payload.find({
			collection: "users",
			where: { email: { equals: adminEmail } },
			depth: 0,
			limit: 1,
			pagination: false,
		});
		if (existingUsers.docs[0]) {
			track("users", false);
		} else {
			await payload.create({
				collection: "users",
				data: { email: adminEmail, password: adminPassword },
			});
			track("users", true);
		}
	} else {
		console.log("ADMIN_EMAIL / ADMIN_PASSWORD not set; skipping admin user.");
	}

	console.log("Seed complete (created / already existed):");
	for (const [collection, { created, existing }] of Object.entries(summary)) {
		console.log(`  ${collection}: ${created} / ${existing}`);
	}
	console.log("LocationSkus per location:");
	for (const [locationTitle, count] of Object.entries(locationSkuCounts)) {
		console.log(
			`  locationId ${locationIdByTitle.get(locationTitle)} (${locationTitle}): ${count}`,
		);
	}

	process.exit(0);
}

seed().catch((error) => {
	console.error("Seed failed:", error);
	process.exit(1);
});
