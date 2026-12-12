import {
	type CollectionBeforeChangeHook,
	type CollectionConfig,
	type FilterOptionsProps,
	type PayloadRequest,
	ValidationError,
	type ValidationFieldError,
	type Where,
} from "payload";
import type { LocationProduct } from "../payload-types";
import { type RelationValue, relationId } from "../utilities/relationId";
import { generalStatusField } from "./common";

type OptionRestriction = NonNullable<
	LocationProduct["optionRestrictions"]
>[number];

const isDefined = <T>(value: T | undefined): value is T => value !== undefined;

const idsOf = (values: RelationValue[] | null | undefined): number[] =>
	(values ?? []).map(relationId).filter(isDefined);

/**
 * Integrity lookups below intentionally use the Local API default
 * (overrideAccess: true) so they do not depend on the editor's read access, and
 * pass `req` so they run inside the same transaction.
 */

/** Product ids already linked to the location, excluding the given document. */
const linkedProductIdsForLocation = async (
	req: PayloadRequest,
	locationId: number,
	excludeId?: number | string,
): Promise<number[]> => {
	const { docs } = await req.payload.find({
		collection: "locationProducts",
		where: {
			and: [
				{ location: { equals: locationId } },
				...(excludeId !== undefined ? [{ id: { not_equals: excludeId } }] : []),
			],
		},
		select: { product: true },
		depth: 0,
		pagination: false,
		req,
	});
	return docs.map((doc) => relationId(doc.product)).filter(isDefined);
};

/** The product currently stored on a link document, if any. */
const storedProductId = async (
	req: PayloadRequest,
	id: number | string,
): Promise<number | undefined> => {
	const doc = await req.payload.findByID({
		collection: "locationProducts",
		id,
		select: { product: true },
		depth: 0,
		disableErrors: true,
		req,
	});
	return relationId(doc?.product);
};

/**
 * Product dropdown: all active products, excluding products already linked to
 * the selected location. Nothing is selectable until a location is chosen.
 *
 * When editing, the link's stored product stays selectable even if it has since
 * been archived: the admin form re-submits every field, and Payload enforces
 * filterOptions server-side on submitted fields, so excluding it would make
 * existing links to a later-archived product uneditable (decision 11).
 */
export const productsForSelectedLocation = async ({
	data,
	id,
	req,
}: Pick<
	FilterOptionsProps<Partial<LocationProduct>>,
	"data" | "id" | "req"
>): Promise<false | Where> => {
	const locationId = relationId(data?.location);
	if (locationId === undefined) return false;

	const [linked, currentProductId] = await Promise.all([
		linkedProductIdsForLocation(req, locationId, id),
		id !== undefined ? storedProductId(req, id) : undefined,
	]);
	const selectable: Where = {
		and: [
			{ status: { equals: "active" } },
			...(linked.length > 0 ? [{ id: { not_in: linked } }] : []),
		],
	};
	return currentProductId === undefined
		? selectable
		: { or: [selectable, { id: { equals: currentProductId } }] };
};

/** Option dropdown (per restriction row): options of the selected product. */
const optionsForSelectedProduct = ({
	data,
}: FilterOptionsProps<Partial<LocationProduct>>): false | Where => {
	const productId = relationId(data?.product);
	if (productId === undefined) return false;
	return { product: { equals: productId } };
};

/** Values dropdown (per restriction row): values of that row's option. */
const valuesForRowOption = ({
	siblingData,
}: FilterOptionsProps<Partial<LocationProduct>>): false | Where => {
	const optionId = relationId(
		(siblingData as Partial<OptionRestriction> | undefined)?.option,
	);
	if (optionId === undefined) return false;
	return { productOption: { equals: optionId } };
};

/**
 * Field validation (including filterOptions) only runs for submitted fields, so a
 * partial update (e.g. changing only `location` or `product`) would skip it. This
 * hook re-validates the merged state and reports all problems at once.
 */
const validateLocationProduct: CollectionBeforeChangeHook<
	LocationProduct
> = async ({ data, operation, originalDoc, req }) => {
	const locationId = relationId(data.location ?? originalDoc?.location);
	const productId = relationId(data.product ?? originalDoc?.product);
	if (locationId === undefined || productId === undefined) return data;

	const errors: ValidationFieldError[] = [];

	// Product must be active when the link is created or re-pointed. Unrelated
	// edits to a link whose product was archived later stay allowed (decision 11).
	const productChanged =
		operation === "create" || relationId(originalDoc?.product) !== productId;
	if (productChanged) {
		const product = await req.payload.findByID({
			collection: "products",
			id: productId,
			select: { status: true },
			depth: 0,
			disableErrors: true,
			req,
		});
		if (product?.status !== "active") {
			errors.push({
				path: "product",
				message: "Only active products can be linked to a location.",
			});
		}
	}

	// One row per (location, product). The compound unique index is the real
	// guarantee (including under concurrent writes); this gives a readable error.
	const linked = await linkedProductIdsForLocation(
		req,
		locationId,
		originalDoc?.id,
	);
	if (linked.includes(productId)) {
		errors.push({
			path: "product",
			message: "This product is already linked to this location.",
		});
	}

	const restrictions: OptionRestriction[] =
		data.optionRestrictions ?? originalDoc?.optionRestrictions ?? [];
	const optionIds = restrictions
		.map((row) => relationId(row.option))
		.filter(isDefined);
	const valueIds = restrictions.flatMap((row) => idsOf(row.values));

	const [options, values] = await Promise.all([
		optionIds.length > 0
			? req.payload.find({
					collection: "productOptions",
					where: { id: { in: optionIds } },
					select: { product: true },
					depth: 0,
					pagination: false,
					req,
				})
			: { docs: [] },
		valueIds.length > 0
			? req.payload.find({
					collection: "productOptionValues",
					where: { id: { in: valueIds } },
					select: { productOption: true },
					depth: 0,
					pagination: false,
					req,
				})
			: { docs: [] },
	]);
	const productIdByOptionId = new Map(
		options.docs.map((doc) => [doc.id, relationId(doc.product)]),
	);
	const optionIdByValueId = new Map(
		values.docs.map((doc) => [doc.id, relationId(doc.productOption)]),
	);

	const seenOptionIds = new Set<number>();
	restrictions.forEach((row, index) => {
		const path = `optionRestrictions.${index}`;
		const optionId = relationId(row.option);
		if (optionId === undefined) {
			errors.push({ path: `${path}.option`, message: "Option is required." });
			return;
		}
		if (productIdByOptionId.get(optionId) !== productId) {
			errors.push({
				path: `${path}.option`,
				message: "This option does not belong to the selected product.",
			});
		}
		if (seenOptionIds.has(optionId)) {
			errors.push({
				path: `${path}.option`,
				message: "Each option can only be restricted once.",
			});
		}
		seenOptionIds.add(optionId);

		const rowValueIds = idsOf(row.values);
		if (rowValueIds.length === 0) {
			errors.push({
				path: `${path}.values`,
				message:
					"Select at least one value, or remove the row to offer all values.",
			});
		}
		const foreign = rowValueIds.filter(
			(valueId) => optionIdByValueId.get(valueId) !== optionId,
		);
		if (foreign.length > 0) {
			errors.push({
				path: `${path}.values`,
				message: `Values ${foreign.join(", ")} do not belong to the selected option.`,
			});
		}
	});

	if (errors.length > 0) {
		throw new ValidationError({
			collection: "locationProducts",
			errors,
			req,
		});
	}

	return data;
};

/**
 * Stores a readable "Location — Product" title for the admin (page heading,
 * list view, relationship labels). Recomputed on every save, so it refreshes
 * whenever the link is saved; renaming a location or product does not update
 * existing links until they are saved again.
 */
const setTitle: CollectionBeforeChangeHook<LocationProduct> = async ({
	data,
	originalDoc,
	req,
}) => {
	const locationId = relationId(data.location ?? originalDoc?.location);
	const productId = relationId(data.product ?? originalDoc?.product);
	if (locationId === undefined || productId === undefined) return data;

	const [location, product] = await Promise.all([
		req.payload.findByID({
			collection: "locations",
			id: locationId,
			select: { title: true },
			depth: 0,
			disableErrors: true,
			req,
		}),
		req.payload.findByID({
			collection: "products",
			id: productId,
			select: { title: true },
			depth: 0,
			disableErrors: true,
			req,
		}),
	]);
	if (location && product) {
		data.title = `${location.title} — ${product.title}`;
	}
	return data;
};

export const LocationProducts: CollectionConfig = {
	slug: "locationProducts",
	labels: {
		singular: "Location Product",
		plural: "Location Products",
	},
	admin: {
		useAsTitle: "title",
		defaultColumns: ["title", "location", "product", "status"],
	},
	indexes: [{ fields: ["location", "product"], unique: true }],
	hooks: {
		beforeChange: [validateLocationProduct, setTitle],
	},
	fields: [
		{
			name: "location",
			type: "relationship",
			relationTo: "locations",
			required: true,
		},
		{
			name: "product",
			type: "relationship",
			relationTo: "products",
			required: true,
			filterOptions: productsForSelectedLocation,
			admin: {
				description:
					"Select a location first. Lists active products not already linked to that location.",
			},
		},
		{
			name: "optionRestrictions",
			label: "Option Restrictions",
			type: "array",
			admin: {
				description:
					"Restrict an option to specific values at this location. Options without a row offer all their active values.",
			},
			fields: [
				{
					name: "option",
					type: "relationship",
					relationTo: "productOptions",
					required: true,
					filterOptions: optionsForSelectedProduct,
				},
				{
					name: "values",
					type: "relationship",
					relationTo: "productOptionValues",
					hasMany: true,
					required: true,
					filterOptions: valuesForRowOption,
				},
			],
		},
		generalStatusField,
		{
			name: "title",
			type: "text",
			admin: {
				readOnly: true,
				position: "sidebar",
				description: "Generated from the location and product on save.",
			},
		},
	],
};
