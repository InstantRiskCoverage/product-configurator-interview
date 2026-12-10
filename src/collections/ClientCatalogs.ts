import type {
	CollectionBeforeValidateHook,
	CollectionConfig,
	FilterOptions,
	Where,
} from "payload";
import { ValidationError } from "payload";
import { generalStatusField } from "./common";

type Id = number | string;
type Ref = Id | { id: Id } | null | undefined;

const toId = (value: Ref): Id | undefined => {
	if (value === null || value === undefined) return undefined;
	return typeof value === "object" ? value.id : value;
};

const toIds = (values: Ref[] | null | undefined): Id[] =>
	(values ?? []).map(toId).filter((id): id is Id => id !== undefined);

const sameId = (a: Id | undefined, b: Id | undefined): boolean =>
	a !== undefined && b !== undefined && String(a) === String(b);

const organizationsOfClient: FilterOptions = ({ data }) => {
	const client = toId(data?.client);
	return client ? { client: { equals: client } } : false;
};

const locationsOfRuleOrganization: FilterOptions = ({ siblingData }) => {
	const organization = toId(
		(siblingData as { organization?: Ref } | undefined)?.organization,
	);
	return organization ? { organization: { equals: organization } } : false;
};

const skusOfProduct: FilterOptions = ({ data }) => {
	const product = toId(data?.product);
	return product ? { product: { equals: product } } : false;
};

const skusOfProductForOrganisation: FilterOptions = ({ data }) => {
	const product = toId(data?.product);
	if (product === undefined) return false;

	const clientSkus = toIds(data?.skus);

	const where: Where = { product: { equals: product } };
	if (clientSkus.length > 0) {
		where.id = { in: clientSkus };
	}
	return where;
};
type FieldError = { message: string; path: string };

const validateAndTitle: CollectionBeforeValidateHook = async ({
	data,
	originalDoc,
	req,
}) => {
	const merged = { ...originalDoc, ...data };
	const clientId = toId(merged.client);
	const productId = toId(merged.product);
	if (clientId === undefined || productId === undefined) return data;

	const { payload } = req;
	const errors: FieldError[] = [];

	const [client, product, productSkus, duplicates] = await Promise.all([
		payload.findByID({
			collection: "clients",
			id: clientId,
			depth: 0,
			req,
			disableErrors: true,
		}),
		payload.findByID({
			collection: "products",
			id: productId,
			depth: 0,
			req,
			disableErrors: true,
		}),
		payload.find({
			collection: "skus",
			where: { product: { equals: productId } },
			limit: 0,
			depth: 0,
			pagination: false,
			req,
		}),
		payload.find({
			collection: "clientCatalogs",
			where: {
				and: [
					{ client: { equals: clientId } },
					{ product: { equals: productId } },
					...(originalDoc?.id ? [{ id: { not_equals: originalDoc.id } }] : []),
				],
			},
			limit: 1,
			depth: 0,
			req,
		}),
	]);

	if (duplicates.totalDocs > 0) {
		errors.push({
			message: "This client already has a catalog row for this product.",
			path: "product",
		});
	}

	const productSkuIds = new Set(productSkus.docs.map((sku) => String(sku.id)));
	const clientSkuIds = toIds(merged.skus);
	const clientSkuSet = new Set(clientSkuIds.map(String));

	for (const skuId of clientSkuIds) {
		if (!productSkuIds.has(String(skuId))) {
			errors.push({
				message: `SKU ${skuId} does not belong to the selected product.`,
				path: "skus",
			});
		}
	}

	const rules: Array<{
		organization?: Ref;
		locations?: Ref[] | null;
		skus?: Ref[] | null;
	}> = merged.organizations ?? [];

	const knownOrganizationIds = rules
		.map((rule) => toId(rule.organization))
		.filter((id): id is Id => id !== undefined);
	const ruleLocationIds = rules.flatMap((rule) => toIds(rule.locations));

	const [organizations, locations] = await Promise.all([
		knownOrganizationIds.length
			? payload.find({
					collection: "organizations",
					where: { id: { in: knownOrganizationIds } },
					limit: 0,
					depth: 0,
					pagination: false,
					req,
				})
			: { docs: [] },
		ruleLocationIds.length
			? payload.find({
					collection: "locations",
					where: { id: { in: ruleLocationIds } },
					limit: 0,
					depth: 0,
					pagination: false,
					req,
				})
			: { docs: [] },
	]);

	const organizationById = new Map(
		organizations.docs.map((doc) => [String(doc.id), doc]),
	);
	const locationById = new Map(
		locations.docs.map((doc) => [String(doc.id), doc]),
	);
	const allLocationsRules = new Set<string>();
	const specificLocationRules = new Set<string>();
	const seenLocations = new Set<string>();

	rules.forEach((rule, index) => {
		const organizationId = toId(rule.organization);
		const base = `organizations.${index}`;
		if (organizationId === undefined) return;

		const organizationKey = String(organizationId);
		const chosenLocationIds = toIds(rule.locations);

		if (chosenLocationIds.length === 0) {
			if (allLocationsRules.has(organizationKey)) {
				errors.push({
					message:
						"This organization already has a rule covering all of its locations.",
					path: `${base}.organization`,
				});
			} else if (specificLocationRules.has(organizationKey)) {
				errors.push({
					message:
						"This rule covers all locations of the organization, which overlaps its rules for specific locations. Remove one of them or list the locations explicitly.",
					path: `${base}.organization`,
				});
			}
			allLocationsRules.add(organizationKey);
		} else {
			if (allLocationsRules.has(organizationKey)) {
				errors.push({
					message:
						"This organization already has a rule covering all of its locations, so these locations overlap it. Remove one of the rules.",
					path: `${base}.locations`,
				});
			}
			specificLocationRules.add(organizationKey);
			for (const locationId of chosenLocationIds) {
				const key = `${organizationKey}:${locationId}`;
				if (seenLocations.has(key)) {
					errors.push({
						message: `Location ${locationId} is already listed for this organization in another rule.`,
						path: `${base}.locations`,
					});
				}
				seenLocations.add(key);
			}
		}

		const organization = organizationById.get(String(organizationId));
		if (!organization || !sameId(toId(organization.client), clientId)) {
			errors.push({
				message: "The organization does not belong to the selected client.",
				path: `${base}.organization`,
			});
		}

		for (const locationId of toIds(rule.locations)) {
			const location = locationById.get(String(locationId));
			if (!location || !sameId(toId(location.organization), organizationId)) {
				errors.push({
					message: `Location ${locationId} does not belong to the selected organization.`,
					path: `${base}.locations`,
				});
			}
		}

		for (const skuId of toIds(rule.skus)) {
			if (!productSkuIds.has(String(skuId))) {
				errors.push({
					message: `SKU ${skuId} does not belong to the selected product.`,
					path: `${base}.skus`,
				});
			} else if (clientSkuSet.size > 0 && !clientSkuSet.has(String(skuId))) {
				errors.push({
					message: `SKU ${skuId} is outside the client-wide SKU limit.`,
					path: `${base}.skus`,
				});
			}
		}
	});

	if (errors.length > 0) {
		throw new ValidationError({ collection: "clientCatalogs", errors }, req.t);
	}

	return {
		...data,
		title: `${client?.title ?? clientId} - ${product?.title ?? productId}`,
	};
};

export const ClientCatalogs: CollectionConfig = {
	slug: "clientCatalogs",
	labels: {
		singular: "Client Catalog",
		plural: "Client Catalogs",
	},
	admin: {
		useAsTitle: "title",
		defaultColumns: ["title", "client", "product", "status"],
		description:
			"Which products a client offers, at which organizations and locations, and which SKUs.",
	},
	indexes: [{ fields: ["client", "product"], unique: true }],
	hooks: {
		beforeValidate: [validateAndTitle],
	},
	fields: [
		{
			name: "title",
			type: "text",
			admin: { readOnly: true, position: "sidebar" },
		},
		generalStatusField,
		{
			name: "client",
			type: "relationship",
			relationTo: "clients",
			required: true,
		},
		{
			name: "product",
			type: "relationship",
			relationTo: "products",
			required: true,
		},
		{
			name: "skus",
			label: "SKUs available to this client",
			type: "relationship",
			relationTo: "skus",
			hasMany: true,
			filterOptions: skusOfProduct,
			admin: {
				description:
					"Leave empty to offer every SKU of the product. Select SKUs to limit the whole client.",
			},
		},
		{
			name: "organizations",
			label: "Organizations providing this product",
			type: "array",
			required: true,
			minRows: 1,
			labels: { singular: "Organization", plural: "Organizations" },
			admin: {
				description:
					"An organization can appear in more than one rule to give different locations different SKUs, but rules must not overlap: a location can be covered by only one rule per organization. No locations means all of the organization's locations, so it cannot be combined with other rules for that organization.",
			},
			fields: [
				{
					name: "organization",
					type: "relationship",
					relationTo: "organizations",
					required: true,
					filterOptions: organizationsOfClient,
				},
				{
					name: "locations",
					type: "relationship",
					relationTo: "locations",
					hasMany: true,
					filterOptions: locationsOfRuleOrganization,
					admin: {
						description:
							"Leave empty if every location of this organization provides the product.",
					},
				},
				{
					name: "skus",
					label: "SKUs at this organization",
					type: "relationship",
					relationTo: "skus",
					hasMany: true,
					filterOptions: skusOfProductForOrganisation,
					admin: {
						description:
							"Leave empty to use the client-wide SKUs (or every SKU if that is empty too).",
					},
				},
			],
		},
	],
};
