# Location ↔ Product Catalog

Connects the organization side (Clients → Organizations → Locations) to the product
catalog (Products → Product Options → Product Option Values) and exposes the result
through read-only API endpoints.

**Out of scope:** SKUs (unchanged, not returned), client/organization scoping of users,
`Products.attributes` validation. See [Open items](#open-items).

## Data model

```
Location ──< LocationProduct >── Product
                  └── optionRestrictions[]  { option → ProductOption,
                                              values (hasMany, ≥ 1) → ProductOptionValue }
```

New collection **`locationProducts`** (`src/collections/LocationProducts.ts`):

| Field | Notes |
|---|---|
| `location` | required |
| `product` | required; unique together with `location` (compound index) |
| `optionRestrictions[]` | optional rows of `option` + allowed `values` |
| `status` | `draft` / `active` / `archived` |
| `title` | read-only, generated as `"<location> — <product>"` on save |

Join fields for admin visibility: `Locations.products` and `Products.locations`.

**Why restriction rows?** Each row limits one option to an allowlist of values; an
option with no row offers all its active values. Rows reference real records (foreign
keys, admin pickers) instead of an untyped JSON map, and the per-option structure
makes the admin form and validation straightforward.

## Admin form and validation

The form cascades: **Location → Product → Option → Values**, using `filterOptions`
(which Payload also enforces server-side for submitted fields):

- **Product:** empty until a location is selected; then active products not already
  linked to that location. When editing, the stored product stays selectable even if
  it was archived since.
- **Option:** options of the selected product.
- **Values:** values of that row's option.

Payload skips validation for fields that are not submitted, so a partial update (e.g.
changing only `product`) could bypass these rules. A `beforeChange` hook therefore
re-validates the merged document (`data` + `originalDoc`) and reports all errors at
once:

- the product is `active` — checked on create and when `product` changes only, so
  links to a later-archived product stay editable;
- no other link exists for the same `(location, product)` (the unique index is the
  real guarantee, including under concurrent writes; the hook gives a readable error);
- each row's option belongs to the product, appears in only one row, and has at least
  one value, all belonging to that option.

Integrity lookups use `overrideAccess: true` (they must not depend on the editor's read
access) and pass `req` to stay in the same transaction.

## API

`src/endpoints/locationCatalog.ts`, registered as root-level endpoints.

| Endpoint | Returns |
|---|---|
| `GET /api/v1/locations/:locationId/products` | `{ location: { id, title }, products: [{ id, handle, title }] }` |
| `GET /api/v1/locations/:locationId/products/:productId` | `{ location, product: { id, handle, title }, options: [{ id, handle, title, values: [{ id, handle, title }] }] }` |

- `401` without a logged-in user (session or API key); `400` for a non-positive-integer
  id; `404` when the location, product or link cannot be served.
- Data-access functions (`getLocationProducts`, `getLocationProductOptions`) are
  separate from the HTTP handlers so they can be tested directly.
- Queries use `overrideAccess: false`, `depth: 0`, no pagination, sorted by `id`.

## Decisions

| # | Decision |
|---|---|
| 1 | An option with no restriction row offers **all its active values** (interim — see Open items). |
| 2 | A restriction row needs **at least one value**; to offer all values, remove the row. |
| 3 | Endpoints require a **logged-in user**; client/organization scoping is out of scope. |
| 4 | Endpoints return **active records only** (links, products, options, values). |
| 5 | A location is served only if the location, **its organization and its client** are all active; otherwise `404`. |
| 6 | A restricted option whose values are all inactive is returned with **`values: []`**, not omitted. |
| 7 | Products are linked **per location**. Organization-level availability was considered and not adopted. |
| 8 | Only **active products** can be linked; existing links to a later-archived product stay editable. |
| 9 | Response keys are **camelCase** with `id`, `handle`, `title`. |
| 10 | The generated `title` is refreshed on every save; renaming a location or product does not update existing links until they are saved again. |

## Implementation notes

- Selecting `optionRestrictions` via `select` drops the hasMany `values` inside array
  rows (SQLite adapter), so the link query fetches the full document at `depth: 0`.
- Integration tests share the dev SQLite database, so `vitest.config.mts` sets
  `fileParallelism: false` to avoid `SQLITE_BUSY`.

## Sample data

`scripts/seed.ts` adds two links (requires a fresh database):

| Location | Product | Restrictions |
|---|---|---|
| Maple & Birch – Flagship Store | Moose T-Shirt | Size → Small |
| Maple & Birch – Outlet Store 1 | Moose T-Shirt | none (all values) |
| Harbour St locations | — | not linked (empty product list) |

## Verification

```sh
pnpm generate:types && npx tsc --noEmit && pnpm lint && pnpm test:int
curl -H "Authorization: users API-Key <your-key>" \
  http://localhost:3000/api/v1/locations/1/products
```

## Open items

1. **Unrestricted options.** Decision 1 is not a stated requirement. The alternative is
   to require a restriction row for every option. The behaviour lives only in
   `getLocationProductOptions` and the hook, so it can change without a schema change.
2. **SKU resolution.** Map a set of selected option values to a SKU, plus SKU integrity
   rules (values belong to the SKU's product, one value per option, no duplicate
   combinations).
3. **Idempotent seed.** A second run fails on unique `handle` constraints; locations,
   SKUs and links need a natural key to find-or-create on.
4. **Separate test database.** `vitest.setup.ts` loads `.env`, so tests run against the
   dev database (they clean up after themselves).
5. **Customer-facing frontend.** Depends on SKU resolution, how customers authenticate
   (endpoints currently need a `Users` session or API key) and how a customer reaches a
   location.
6. **More tests.** Playwright tests of the admin form cascade, HTTP-level tests through
   the real route with session and API-key auth, and a seed-script test.
