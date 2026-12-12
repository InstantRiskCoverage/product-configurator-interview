# Location ↔ Product Catalog — Implementation Plan

Status: **Revisions 1–3 implemented** (see
[Revision 3](#revision-3--product-dropdown-shows-all-active-products), which supersedes
the organization-availability parts of
[Revision 2](#revision-2--admin-form-cascade--organization-product-availability)).

## Goal

Connect the organization side (Clients → Organizations → Locations) to the product
catalog (Products → Product Options → Product Option Values) and expose the connected
data through read-only API endpoints, using the existing Payload CMS (SQLite)
architecture.

## Scope

- **In scope:** Locations ↔ Products, Product Options, Product Option Values.
- **Out of scope:** SKUs (no changes, not returned); client/organization-level scoping /
  tenant isolation (`Users` has no link to a client or organization; not required for
  now); `Products.attributes` validation.

## Approved decisions

| # | Decision |
|---|---|
| 1 | Within a link row, an option with **no selected values** → **all active values** of that option are offered. *Interim behaviour — not a stated requirement; see Open items (TODO clarification).* |
| 2 | Endpoints require a **logged-in user** (session or API key) → `401` otherwise. Client/organization scoping is out of scope. |
| 3 | Endpoints return **active records only**. |
| 4 | Response keys use **camelCase** with `id`, `handle`, `title`. |
| 5 | Paths: **`/api/v1/locations/:locationId/products`** and **`/api/v1/locations/:locationId/products/:productId`**. |
| 6 | ~~*(Rev 2)* Product availability is defined at **organization** level.~~ **Superseded by Rev 3:** no organization-level availability. |
| 7 | ~~*(Rev 2)* Endpoints also enforce organization availability.~~ **Superseded by Rev 3.** |
| 8 | *(Rev 2)* Option restrictions are **per-option rows**; each row requires **at least one value**. An option without a row offers all its active values. |
| 9 | *(Rev 2)* A location is served only when the location **and its organization and client** are all `active`; otherwise `404`. |
| 10 | *(Rev 3)* Product dropdown lists **all active products**, regardless of the location's organization; empty until a location is selected; products already linked to the location are excluded (current product kept when editing). |
| 11 | *(Rev 3)* Saving a link to a **non-active product** is rejected — checked on **create and when `product` changes** only, so existing links to a later-archived product stay editable. |

## Data model

New junction collection `locationProducts`, adapted from the original
(MongoDB-oriented) whiteboard design where each location–product document embedded a
map of allowed option values keyed by option id.

```
Location ──< LocationProduct >── Product
                  │
                  └── optionValues (hasMany → ProductOptionValue)
```

Option values are stored as a **flat relationship list** rather than a map keyed by
option. Each value already references its option, so grouping is derived at read time.
This avoids redundant data that could disagree, and gives real foreign keys and an
admin picker instead of an untyped JSON blob.

### Payload behaviour that shapes the design

- `filterOptions` on a relationship field is enforced **server-side** in field
  validation, not only in the admin picker.
- On partial updates, Payload **skips validation of fields that were not submitted**.
  A `PATCH { product: 2 }` would not re-check existing `optionValues`. A collection-level
  `beforeChange` hook therefore re-validates the merged state (`data` + `originalDoc`).

## Steps

### 1. New collection — `src/collections/LocationProducts.ts`

- Fields: `status` (`generalStatusField`), `location` (required), `product` (required),
  `optionValues` (hasMany, `filterOptions` restricts to the selected product's values;
  admin description: "Leave empty to offer all active option values of the product.").
- Compound unique index on `(location, product)`.
- `beforeChange` hook operating on merged `data` + `originalDoc`:
  - friendly duplicate-pair error (the unique index remains the real guarantee and
    covers races);
  - rejects option values not belonging to the selected product.
- `status` is deliberately **not** part of `filterOptions`: archiving a value must not
  make existing rows unsaveable. Endpoints filter to `active` at read time.
- Integrity lookups use the Local API default `overrideAccess: true` (data integrity
  must not depend on the editor's read access) and pass `req` for transaction safety.

### 2. Join fields (admin visibility)

- `src/collections/Locations.ts`: `products` → join on `locationProducts.location`.
- `src/collections/Products.ts`: `locations` → join on `locationProducts.product`.

### 3. Register — `src/payload.config.ts`

- `withGroup(LocationProducts, "Product")` in `collections`.
- Root-level `endpoints: locationCatalogEndpoints` so paths resolve under `/api/v1/...`.

### 4. Types

- `pnpm generate:types` → `src/payload-types.ts`.
- The SQLite adapter pushes schema in dev; no migrations folder exists, so no migration
  file is required.

### 5. Endpoints — `src/endpoints/locationCatalog.ts`

Data-access functions are separated from HTTP handlers so they can be tested directly.

- `getLocationProducts(req, locationId)`
  - Location must be active → else `404`.
  - Active link rows for the location → active products.
  - Returns `{ location: { id, title }, products: [{ id, handle, title }] }`.
- `getLocationProductOptions(req, locationId, productId)`
  - Location, product and link row must all be active → else `404`.
  - Active options of the product → active values of those options.
  - Per option: if the link row selects values for that option, keep only those;
    otherwise keep all.
  - If an option's selected values are all inactive, the option is still returned
    with `values: []` (not omitted), so the client can see it is unavailable at that
    location. *(Confirmed.)*
  - Returns
    `{ location, product: { id, handle, title }, options: [{ id, handle, title, values: [{ id, handle, title }] }] }`.
- Handlers (`Endpoint[]`, method `get`):
  - `401` when `req.user` is absent.
  - `400` when a path id is not a positive integer.
  - Otherwise delegate and return `Response.json`.
- All queries pass `req` with `overrideAccess: false`, `pagination: false`, `depth: 0`,
  sorted by `id` (creation order — deterministic without assuming a business ordering).
- Explicit response types, mapped from generated `payload-types`.

### 6. Sample data — `scripts/seed.ts`

Link rows added after locations and products, using the existing handle → id map
pattern:

| Location | Product | Offered values |
|---|---|---|
| Maple & Birch – Flagship | Moose T-Shirt | Small only (Colour, Style unset → all) |
| Maple & Birch – Outlet 1 | Moose T-Shirt | Unset → all |
| Harbour St – Vancouver Mall | Moose T-Shirt | Black, Medium, Large |
| Harbour St – Outlet | *(not linked)* | Demonstrates an empty product list |

The seed is currently not idempotent and requires a fresh database — see Open items
(TODO: idempotent seed).

### 7. Integration tests — `tests/int/locationCatalog.int.spec.ts`

- Collection: rejects a foreign-product value; rejects a duplicate pair; PATCH that
  changes only `product` with mismatched existing values is rejected.
- `getLocationProducts`: active filtering; empty list for an unlinked location; `404`
  for an inactive or missing location.
- `getLocationProductOptions`: selected values filter that option; unset option returns
  all active values; archived values/options excluded; `404` for a missing link.
- Handlers: `401` without a user; `400` for a bad id.
- Note: `vitest.setup.ts` loads `.env`, so tests run against the **dev database**. Tests
  create their own records (unique handles, own test user) and clean up afterwards.

### 8. Verification

- `pnpm generate:types`
- `npx tsc --noEmit` (existing devDependency)
- `pnpm lint`
- `pnpm test:int`
- Manual check with your own API key:

  ```sh
  curl -H "Authorization: users API-Key <your-key>" \
    http://localhost:3000/api/v1/locations/1/products
  ```

### 9. Pull request

- Short PR description: approach, decisions, open TODO.
- No commit or push without explicit approval.

## Files

- **New:** `src/collections/LocationProducts.ts`, `src/endpoints/locationCatalog.ts`,
  `src/utilities/relationId.ts`,
  `tests/int/locationCatalog.int.spec.ts`
- **Modified:** `src/collections/Locations.ts`, `src/collections/Products.ts`,
  `src/payload.config.ts`, `scripts/seed.ts`, `src/payload-types.ts` (generated)
- **No new dependencies.**

## Open items

1. **TODO (clarification):** semantics of an option that is not restricted on a link.
   This is not a stated requirement. It is implemented for now as "all active values of
   that option are offered" (Rev 2: an option without a restriction row). The
   alternative is to require a restriction row for every option (enforced in the
   `beforeChange` hook). The behaviour is isolated to the per-option filtering in
   `getLocationProductOptions` and the hook, so it can be changed without a schema
   change.
2. **TODO (deferred — later round):** make `scripts/seed.ts` idempotent. Today a second run fails on the unique
   `handle` constraints, and locations / SKUs have no handle to match on. Approach to be
   agreed (e.g. find-or-create by handle for clients, organizations, products, options
   and option values; a natural key for locations, SKUs and link rows, such as
   location title + organization, SKU product + option-value set, and the
   `(location, product)` pair).
3. **TODO:** use a separate test database. `vitest.setup.ts` loads `.env`, so integration
   tests run against the dev database (they clean up after themselves, but share it
   with the dev server). Point Vitest at its own SQLite file (e.g. via `test.env` or a
   `DATABASE_URL` override in the setup file). `fileParallelism: false` in
   `vitest.config.mts` (added to avoid `SQLITE_BUSY` between test files) stays needed
   while all test files share one database.
4. **TODO:** build a customer-facing frontend that consumes the location catalogue
   APIs, lets customers select products and options, and identifies the matching SKU.
   Depends on / to be scoped together with:
   - SKU resolution (SKUs are currently out of scope for the API): an endpoint or
     response field that maps a set of selected option values to a SKU, plus SKU
     integrity rules (values belong to the SKU's product, one value per option, no
     duplicate combinations);
   - how customers authenticate: the endpoints currently require a `Users`
     (admin-panel) session or API key;
   - how a customer reaches a location (no client/organization → location lookup
     endpoint yet);
   - where it lives: the existing `src/app/(frontend)` route group is the natural
     home (no new dependencies).
5. **TODO:** write further tests for the new implementation. Existing coverage:
   `tests/int/locationCatalog.int.spec.ts` (Local API / function-level integration
   tests). Not yet covered:
   - end-to-end (Playwright) tests of the admin Location Product form cascade
     (Location → Product → Option → Values) and its validation messages;
   - HTTP-level tests of `/api/v1/locations/...` through the real route with session
     and API-key authentication;
   - the seed script (runs cleanly on a fresh database and produces the expected
     links).

---

## Revision 2 — admin form cascade & organization product availability

Status: **implemented**. Triggered by admin UI review of the Location Product form:
no per-option dropdown, and no cascading filters.

### Required form behaviour

1. **Location** is selected first.
2. **Product** dropdown shows only products **available to the location's
   organization**, excluding products **already linked to that location** (the current
   product stays selectable when editing). Empty until a location is selected.
3. Per restriction row: **Option** dropdown shows only options of the selected product.
4. Per restriction row: **Values** dropdown shows only values of that row's option.

All dropdown filters use `filterOptions`, which Payload also enforces server-side on
submitted fields. The `beforeChange` hook re-validates the merged state so partial
updates cannot bypass them.

```
Location:  [Harbour St - Outlet Store v]
Product:   [Moose T-Shirt v]      ← org-available, not already linked here
Option restrictions
  ┌ Option: [Size v]     Values: [Small x] [Medium x] v ┐
  └ Option: [Colour v]   Values: [Black x]            v ┘
  [+ Add restriction]                (Style has no row → all active values)
Status:    [active v]
```

### Data model changes

```
Organization ── availableProducts (hasMany → Product)
Location ──< LocationProduct >── Product
                  └── optionRestrictions[]  { option → ProductOption,
                                              values (hasMany, required) → ProductOptionValue }
```

- **`Organizations.availableProducts`** — new `relationship`, `relationTo: "products"`,
  `hasMany: true`, edited on the organization. Chosen over a separate
  `organizationProducts` junction collection because availability has no attributes of
  its own (no status, no per-org option data); it can be promoted to a collection later
  if that changes.
- **`Products.organizations`** — join on `organizations.availableProducts` (admin
  visibility, mirrors `Products.locations`).
- **`LocationProducts.optionValues`** (flat list) is **replaced** by
  **`optionRestrictions`** (array):
  - `option` — relationship → `productOptions`, required, `filterOptions`:
    `product = data.product`.
  - `values` — relationship → `productOptionValues`, `hasMany`, required (≥ 1),
    `filterOptions`: `productOption = siblingData.option`.
- Field order: `location`, `product`, `optionRestrictions`, `status`.
- Dev DB impact: `location_products` is empty, so dropping the old column loses no
  data. The dev server may still ask to confirm the schema change on restart.

### Validation (`beforeChange` hook, merged `data` + `originalDoc`)

- Product is in the location's organization `availableProducts`.
- No other link exists for `(location, product)` (unique index remains the guarantee).
- Each restriction's `option` belongs to the selected product.
- Each restriction's `values` belong to that row's `option` and are non-empty.
- No option appears in more than one restriction row.

`product` `filterOptions` (async): look up the location's organization →
`id in availableProducts` and `id not_in` products already linked to the location
(excluding the current document). Returns `false` (no options) when no location is
selected or the organization has no available products.

### Endpoint changes (`src/endpoints/locationCatalog.ts`)

Response shapes are **unchanged**.

- `getLocationProducts`: additionally restricts products to the location's
  organization `availableProducts`.
- Both functions: the location is found only if the location, its organization and
  its client are all `active` (decision 9); otherwise `null` → `404`.
- `getLocationProductOptions`: `404` if the product is not available to the location's
  organization. Per option: if a restriction row exists, its active values; otherwise
  all active values. A row whose values are all inactive still yields `values: []`.

### Seed changes (`scripts/seed.ts`)

- After products are created, set `availableProducts: [moose-tshirt]` on
  **Maple & Birch – Canada Wide only**. Both Harbour St organizations get no available
  products.
- Link rows rewritten as restriction rows. The Vancouver Mall link is removed (its
  organization does not have Moose T-Shirt, so it would fail validation):

| Location | Organization | Restrictions |
|---|---|---|
| Maple & Birch – Flagship | Maple & Birch – Canada Wide | Size → Small |
| Maple & Birch – Outlet 1 | Maple & Birch – Canada Wide | *(none → all values)* |
| Harbour St – Vancouver Mall | Harbour St – Canada West | *(not linked — org has no products)* |
| Harbour St – Outlet | Harbour St – Canada East | *(not linked — org has no products)* |

### Test changes (`tests/int/locationCatalog.int.spec.ts`)

Update fixtures to restriction rows and organization availability, then add:

- rejects a product not available to the location's organization;
- rejects an option from another product;
- rejects a value from a different option of the same product;
- rejects a restriction row with no values;
- rejects duplicate option rows;
- partial update (change `location` to one whose organization lacks the product) is
  rejected;
- `getLocationProducts` / `getLocationProductOptions` hide links whose product was
  removed from the organization's `availableProducts`;
- `product` `filterOptions` excludes products already linked to the location but keeps
  the current product when editing.
- endpoints return `404` when the location's organization or client is not active.

### Implementation notes

- Selecting `optionRestrictions` via `select` drops the hasMany `values` nested in the
  array rows (observed with the SQLite adapter), so the link query in
  `getLocationProductOptions` fetches the full document at `depth: 0`.
- `productsForSelectedLocation` is exported so the dropdown filter can be tested
  directly.

### Files

- **Modified:** `src/collections/Organizations.ts`, `src/collections/Products.ts`,
  `src/collections/LocationProducts.ts`, `src/endpoints/locationCatalog.ts`,
  `scripts/seed.ts`, `tests/int/locationCatalog.int.spec.ts`, `src/payload-types.ts`
  (generated), this document.
- **No new dependencies.**

---

## Revision 3 — product dropdown shows all active products

Status: **implemented**. Replaces Revision 2's organization-level product
availability (decisions 6 and 7).

### Required behaviour

- **Product dropdown:** empty until a location is selected; then all **active**
  products in the catalogue, excluding products already linked to that location (the
  current product stays selectable when editing).
- **Save:** product must be `active` on create or when `product` changes (decision 11);
  duplicate `(location, product)`
  still rejected; option-restriction rules from Revision 2 unchanged.
- **Option / Values dropdowns and restriction rows:** unchanged from Revision 2.
- **Endpoints:** decision 9 (location, organization and client active) unchanged;
  organization availability filter removed.

### Changes

- `src/collections/Organizations.ts` — remove `availableProducts`.
- `src/collections/Products.ts` — remove the `organizations` join.
- `src/collections/LocationProducts.ts`
  - `productsForSelectedLocation`: `false` without a location; otherwise
    `status = active` and `id not_in` products already linked to the location
    (excluding the current document).
  - Hook: drop the organization-availability check; add an "inactive product" check on
    create or when `product` changes; keep duplicate and restriction checks.
  - Product field description updated accordingly.
- `src/endpoints/locationCatalog.ts` — `findServedLocation` keeps the location /
  organization / client `active` check but no longer loads `availableProducts`;
  product filtering by organization removed from both functions.
- `scripts/seed.ts` — remove the organization availability data and step. Link rows
  unchanged: only the two Maple & Birch links (Flagship: Size → Small; Outlet 1: no
  restrictions); Harbour St locations stay unlinked.
- `tests/int/locationCatalog.int.spec.ts`
  - Remove: organization-availability rejection, location-change availability
    re-validation, "hides links to products removed from the organization",
    organization-based dropdown cases, `orgNone` / `orgRemoval` fixtures.
  - Add: dropdown lists all active products (excludes draft/archived) for an unlinked
    location; excludes linked products and keeps the current one when editing; save
    rejects a non-active product on create and on product change, but allows an
    unrelated edit (e.g. status) to a link whose product was archived later; partial
    update changing only `location` to one
    where the product is already linked is rejected (duplicate).
- `src/payload-types.ts` regenerated. Dev DB: `organizations_rels` holds no
  `availableProducts` rows, so removing the field loses no data.

### Resolved points (Revision 3)

1. Inactive-product check runs on create and when `product` changes only.
2. Seed keeps only the two Maple & Birch links.

### Implementation notes (Revision 3)

- When editing, the product dropdown filter also allows the link's **stored** product
  even if it is no longer active. The admin form re-submits every field and Payload
  enforces `filterOptions` server-side on submitted fields, so without this an
  existing link to a later-archived product could not be saved (decision 11).
- Test fixtures link a product while active and archive it afterwards, since linking
  a non-active product is now rejected.

---

## Addition — readable Location Product title

Status: **implemented**.

- `locationProducts.title`: read-only text field (sidebar), `useAsTitle`, first list
  column. Set by a `beforeChange` hook (after validation) to
  `"<location title> — <product title>"`.
- Recomputed on every save of the link. Renaming a location or product does **not**
  update existing links until they are saved again.
- Links created before this change have no title until re-saved.
