/** A relationship value as stored (id) or populated (document with an id). */
export type RelationValue = number | { id: number } | null | undefined;

/** Normalizes a relationship value to its id, regardless of population depth. */
export const relationId = (value: RelationValue): number | undefined =>
	value == null ? undefined : typeof value === "object" ? value.id : value;
