import {
	type Condition,
	type Field,
	type SelectField,
	type TextFieldSingleValidation,
	ValidationError,
} from "payload";

const handlePattern = /^[a-zA-Z0-9-]+$/;

const handleValidation: TextFieldSingleValidation = async (
	handle: string | null | undefined,
) => {
	if (handle === undefined || handle === null) return "Handle must be provided";
	if (handlePattern.exec(handle)) return true;
	return "Invalid characters in handle";
};

export const handleField: Field = {
	name: "handle",
	type: "text",
	unique: true,
	required: true,
	validate: handleValidation,
};

export const titleField: Field = {
	name: "title",
	type: "text",
	required: true,
};

export const generalStatusField: SelectField = {
	name: "status",
	type: "select",
	hasMany: false,
	options: ["draft", "active", "archived"],
	defaultValue: "active",
	required: true,
};

/**
 * Tenant scope: exactly one of `client`, `organization` or `location` is set.
 * Used by availability rules (what a rule applies to) and by customer users
 * (what part of the tenant tree they may see and manage).
 */
export type ScopeLevel = "client" | "organization" | "location";

export interface ScopeRef {
	level: ScopeLevel;
	id: number;
}

export const SCOPE_LEVELS: readonly ScopeLevel[] = [
	"client",
	"organization",
	"location",
];

export const SCOPE_COLLECTION = {
	client: "clients",
	organization: "organizations",
	location: "locations",
} as const satisfies Record<ScopeLevel, string>;

export const scopeFields = ({
	description,
	condition,
}: {
	description: string;
	condition?: Condition;
}): Field[] => [
	{
		type: "row",
		admin: { condition },
		fields: SCOPE_LEVELS.map(
			(level): Field => ({
				name: level,
				type: "relationship",
				relationTo: SCOPE_COLLECTION[level],
				index: true,
				admin: {
					width: "33%",
					description: level === "client" ? description : undefined,
				},
			}),
		),
	},
];

/** Reads a relationship value that may be an ID, numeric string, or populated document. */
export const relationId = (value: unknown): number | null => {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
	if (value && typeof value === "object" && "id" in value) {
		return relationId((value as { id: unknown }).id);
	}
	return null;
};

export const relationIds = (values: unknown): number[] =>
	Array.isArray(values)
		? values.map(relationId).filter((id): id is number => id !== null)
		: [];

/**
 * Columns for the related-records (join) tables on a record's page. Payload's
 * defaults include relationship columns, and in these tables Payload fills
 * only the first row's relationship cell: the rest read "<No Product>". The
 * label or title already names those records, so the tables show plain
 * fields instead.
 */
export const JOIN_COLUMNS = {
	organizations: ["handle", "title", "status"],
	locations: ["title", "status", "address"],
	productOptions: ["handle", "title", "status"],
	productOptionValues: ["handle", "title", "status"],
	skus: ["label"],
} satisfies Record<string, string[]>;

/**
 * `filterOptions` for a picker on a form that has a `product` field: once a
 * product is chosen, offer only records whose `path` points to it.
 */
export const filterByProduct =
	(path: string) =>
	({ data }: { data: { product?: unknown } }) => {
		const productId = relationId(data?.product);
		return productId === null ? true : { [path]: { equals: productId } };
	};

/**
 * Returns the single scope set on `data`, `null` if none is set, or throws
 * a message if more than one is set.
 */
export const readScope = (
	data: Partial<Record<ScopeLevel, unknown>> | undefined | null,
): ScopeRef | null => {
	const set = SCOPE_LEVELS.flatMap((level) => {
		const id = relationId(data?.[level]);
		return id === null ? [] : [{ level, id }];
	});
	if (set.length > 1) {
		throw new Error("Set exactly one of client, organization or location.");
	}
	return set[0] ?? null;
};

/**
 * True for the database's unique-constraint error on `field` (Payload turns it
 * into a generic "Value must be unique" ValidationError). Used to report a
 * write that raced past a hook's duplicate check as the same 409.
 */
export const isUniqueViolation = (error: unknown, field: string): boolean => {
	if (!(error instanceof ValidationError)) return false;
	const snake = field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
	const errors = (error.data as { errors?: Array<{ path?: string }> })?.errors;
	return Boolean(errors?.some((e) => e.path === field || e.path === snake));
};
