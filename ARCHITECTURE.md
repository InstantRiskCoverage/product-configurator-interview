# Availability rules: architecture and trade-offs

How clients, organizations and locations are connected to the product catalog,
and why it is built this way. The README has the short version and the API.

## The problem

A location sells products. Which products, and which variants (SKUs) of them,
depends on decisions made at three levels of the tenant tree (client,
organization, location) by two kinds of people: IRC staff (contracts,
underwriting, regulation) and the client's own staff (store preferences).
An end user configuring a product at a location needs the options and values
that lead to a SKU that can actually be sold there, and nothing else.

## The model

```mermaid
erDiagram
    CLIENTS ||--o{ ORGANIZATIONS : "has many"
    ORGANIZATIONS ||--o{ LOCATIONS : "has many"

    PRODUCTS ||--o{ PRODUCT_OPTIONS : "has many"
    PRODUCT_OPTIONS ||--o{ PRODUCT_OPTION_VALUES : "has many"
    PRODUCTS ||--o{ SKUS : "has many"
    SKUS }o--o{ PRODUCT_OPTION_VALUES : "composed of"

    CLIENTS |o--o{ AVAILABILITY_RULES : "client FK (nullable)"
    ORGANIZATIONS |o--o{ AVAILABILITY_RULES : "organization FK (nullable)"
    LOCATIONS |o--o{ AVAILABILITY_RULES : "location FK (nullable)"
    PRODUCTS ||--o{ AVAILABILITY_RULES : "product FK"
    AVAILABILITY_RULES }o--o{ PRODUCT_OPTION_VALUES : "optionValues"
    AVAILABILITY_RULES }o--o{ SKUS : "skus"

    AVAILABILITY_RULES {
        int id PK
        string label "Auto-generated display label"
        int client_id FK "Exactly one of client/org/location"
        int organization_id FK "Exactly one of client/org/location"
        int location_id FK "Exactly one of client/org/location"
        int product_id FK
        string source "internal | customer"
        string mode "allowAll | allowOnly | exclude | block"
        string status "draft | active | archived"
        string uniqueKey UK "Non-null when active: scope|product|source|mode"
        string reason "Internal explain notes"
    }
```

A rule says "for this tenant and this product, narrow the sellable SKUs like
this". Four modes cover what is needed:

| Mode        | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| `allowAll`  | The grant: entitles the client to the product. Only internal client-level rules may use it. |
| `allowOnly` | For each option it lists values for, the SKU's value must be one of them. If it lists SKUs, the SKU must be one of them. |
| `exclude`   | SKUs using any listed value, and listed SKUs, are removed.                               |
| `block`     | The product is not available at this tenant or below.                                    |

## How availability is resolved

```mermaid
flowchart LR
    subgraph Actors["Actors & Consumers"]
        STAFF["IRC Staff (role: internal)"]
        CUST["Customer Users (role: customer, tenant-bound)"]
        USER["End Users, Partners & Checkout"]
    end

    subgraph Surface["Payload Access Control & /api/v1 Endpoints"]
        COLL["/api/availabilityRules + Admin UI (row-level RBAC)"]
        READ["GET /api/v1/locations/:id/products & /:handle"]
        VAL["POST /api/v1/locations/:id/products/:handle/validate"]
    end

    subgraph Engine["Pure Resolution Pipeline (src/availability)"]
        SVC["service.ts (unbounded batched loads, availabilityVersion)"]
        RES["resolve.ts (opt-in -> status -> intersection -> SKU-derived options)"]
    end

    subgraph Store["SQLite / PostgreSQL"]
        DB["Tenants + Catalog + AvailabilityRules (uniqueKey + versions)"]
    end

    STAFF --> COLL
    STAFF -. "?explain=true (internal only)" .-> READ
    CUST --> COLL
    USER --> READ
    USER --> VAL

    COLL --> DB
    READ --> SVC
    VAL --> SVC
    SVC --> DB
    SVC --> RES
```

`src/availability/resolve.ts` is a pure function: tenant chain + product graph
+ rules in, sellable SKUs and options out. It has no Payload or database
imports, so it is unit tested directly and could back other callers (quote
and bind, a GraphQL resolver, a background job) unchanged.

1. **Opt-in entitlement.** A product is available only under a client with an
   active internal client-level `allowAll` rule (the grant) for it. Adding a
   product to the catalog never exposes it to existing clients, and an
   `allowOnly` or `exclude` rule never grants, so writing a restriction for a
   client that is not yet contracted cannot start sales.
2. **Status.** The client, organization, location and product must be active.
   SKUs that use an inactive option or value drop out.
3. **Intersection.** A SKU must pass every active rule on the location's client,
   organization and location, from both sources. Rules can only remove SKUs, so:
   - a lower tier or a customer can never widen what IRC allowed;
   - the result does not depend on the order rules are evaluated in.
4. **Options come from SKUs.** Options and values are built from the SKUs that
   survive, so the configurator never offers a value that leads nowhere. An
   option with one value left is returned as `locked` with a `defaultValueId`.

`?explain=true` (internal users only) returns, for each removed SKU, which rule
removed it, at which level, from which source, and the rule's `reason`.

## Who can do what

Users have a `role`:

- **internal**: IRC staff. Full access.
- **customer**: bound to exactly one client, organization or location.
  - Can read: their tenant, its ancestors (read-only) and its descendants,
    and the catalog entries (products, options, values, SKUs) of products
    their client is entitled to. Other products stay hidden, so a customer
    cannot list what other clients buy. "Entitled" means an active internal
    client grant and no active internal client block: the block wins, as it
    does in the resolver.
  - Can manage: `customer` rules on their tenant and its descendants, for
    entitled products only, through the standard `/api/availabilityRules`
    API. If the entitlement is revoked or the client is blocked, their rules
    for that product are hidden from them along with the product.
  - Cannot see internal rules (their `reason` may hold underwriting notes),
    change the catalog or tenants, create users, or change their own role or
    tenant.
  - Cannot read rule history (`/api/availabilityRules/versions`). Payload
    checks history access separately from `read`, and old versions include
    internal rules, so history is staff-only.

Access is enforced in Payload access functions and hooks on the collections,
so it holds for the REST API, GraphQL and the admin panel alike. The public
`/api/v1/...` endpoints read as the system, but only ever return resolved
availability, never rules.

Users created before roles existed have no role and are treated as internal
(they were all staff). The `role` field has no database default on purpose: a
default of `customer` would have turned every existing admin into a customer
when the column was added.

## Integrity

- **One active rule per tenant, product, source and mode.** Rules of different
  modes combine cleanly (an `allowOnly` and an `exclude` from the same author
  is fine), but two of the same kind would be confusing to edit. This is a
  unique `uniqueKey` column, filled by a hook and null for non-active rules, so
  concurrent writes cannot both succeed. A hook checks first to give a clear
  409; if a write races past it, the database rejects it and the REST API maps
  that error to the same 409.
- **Selections belong to the product.** Option values and SKUs on a rule must
  be part of the rule's product. `allowOnly` and `exclude` need at least one
  selection; `allowAll` and `block` clear any.
- **SKUs are well formed.** On create, or when its product or values change, a
  SKU must have exactly one value for each active option of its product, and
  every value must belong to that product. The resolver also refuses to sell a
  SKU that breaks this (one saved before these checks, say), with the code
  `SKU_MALFORMED`. New options therefore start as `draft`: an option created
  active would make every existing SKU of a live product unsellable at once.
  To add an option to a live product, create it as draft, create the SKUs that
  use its values, then activate it to switch over.
- **One SKU per combination.** Two SKUs with the same values would make a
  selection ambiguous at bind time. A hidden unique `combinationKey` column
  (product and sorted value IDs) enforces this, with the same 409 pre-check
  and database fallback as rules. `pnpm backfill:skus` fills the key (and
  labels) for SKUs saved before it existed, and lists any it cannot key, such
  as existing duplicates, instead of guessing which one to keep.
- **Deleting does not widen.** Deleting a record clears relationships that
  point at it. An allowlist that lost its only value would otherwise allow
  everything. So:
  - an option value used by a SKU or by a non-archived rule cannot be deleted
    or moved to another option (archive it instead), and a SKU used by a
    non-archived rule cannot be deleted;
  - an option that still has values cannot be deleted or moved to another
    product;
  - a product, client, organization or location that anything still points at
    (options, SKUs, child tenants, rules including archived ones, customer
    users) cannot be deleted. The database would otherwise refuse with a raw
    500, or clear the reference and leave a rule with no tenant. Archive it
    instead;
  - as a second line of defence, an `allowOnly` rule with any selection the
    resolver cannot match allows nothing. Dropping only the unmatched value
    would turn "Black and Small" into "Black, any size".
- **Nothing is silently capped.** Every load uses `pagination: false` with no
  limit. A truncated rule list would make *more* SKUs available, so the system
  must never drop rules to save a query.
- **Outages are not "not found".** Lookups only turn a missing record into a
  404. If the database fails, the error surfaces as a 500, so a checkout can
  retry instead of reading "this location is gone" and rejecting a valid
  quote.

## Quotes and binding

```mermaid
sequenceDiagram
    participant UI as Configurator / Partner
    participant API as /api/v1 Endpoints
    participant Res as resolve.ts
    participant DB as Payload / SQL

    UI->>API: GET /api/v1/locations/:id/products/:handle
    API->>DB: Load tenant chain, active rules & product graph
    API->>Res: resolveAvailability(tenant, product, rules)
    Res-->>API: Pruned options (locked/defaultValueId) + valid SKUs
    API-->>UI: 200 OK { options, skus, availabilityVersion }

    Note over UI: User configures options, and the UI cross-filters SKUs locally

    UI->>API: POST /api/v1/locations/:id/products/:handle/validate { skuId, availabilityVersion }
    API->>DB: Load tenant chain, active rules & product graph (current state)
    API->>Res: resolveAvailability(tenant, product, rules)
    Res-->>API: Current valid SKUs + current availabilityVersion
    alt Product still sold at this location
        API-->>UI: 200 OK { valid, sku, availabilityVersion, availabilityChanged }
    else Product no longer sold here (or never existed)
        API-->>UI: 404 Not Found (no availabilityChanged)
        Note over UI: Treat as a failed validation: re-quote
    end
```

Rules and the catalog change over time, but a quote is made at one moment and
bound later. Every response includes an `availabilityVersion`: a hash of the
rules that applied (id and last edit) and of the SKUs that came out available.
Store it with the quote and send it to `validate` at bind time;
`availabilityChanged: true` means a rule or the catalog changed in between,
for example a SKU or option value was archived.

If the whole product stops being sold at the location between quote and bind
(blocked, entitlement removed, product archived), public `validate` answers
**404**, without `availabilityChanged`: the same answer as for a product that
never existed, so the API does not reveal which products exist. Checkout
clients must treat a 404 from `validate` as a failed validation and re-quote.

## Decisions and trade-offs

**Three scope fields instead of one polymorphic relationship.** A polymorphic
`scope` field makes "exactly one tenant" part of the field itself. Three
nullable relationships need a hook to enforce that, but they are simpler to
query (`{ location: { in: [...] } }`), to index, to build the unique key from,
and to join from each tenant collection. The same pattern binds customer users
to their tenant.

**The grant is an explicit mode, not any internal client rule.** An earlier
version treated every internal client-level rule except `block` as the grant.
That meant a rule written to *narrow* a client (say, "exclude Small") would
also *entitle* it if no grant existed yet, so staff could start sales by adding
a restriction. Now only `allowAll` grants, and `allowAll` is refused anywhere
it would mean nothing (below the client, or from a customer), so every
`allowAll` row is a grant and every other row only narrows. A separate grants
collection would make the split even more explicit; keeping one table keeps
one place to look for everything that affects a client.

**Four modes instead of a richer rule language.** Option-level rules were left
out: every SKU has a value for every option, so "allow only these options"
removes everything and "exclude this option" removes the product (that is
`block`). Pinning an option to one value is `allowOnly` with one value, and the
API then returns it as `locked`. Fewer settings means fewer combinations an
admin can get wrong and fewer to test.

**SKUs are the unit of sale.** Availability is computed per SKU and the full
surviving SKU matrix is returned, which lets the frontend cross-filter options
instantly. This assumes SKUs are enumerated. For products whose options
multiply into very large matrices (some insurance products), the same rules
could instead be evaluated against a chosen set of values, without storing
every combination.

**No new identifiers on existing collections.** Locations are addressed by ID
and products by their existing handle. Adding a required unique `handle` to
locations or a `skuCode` to SKUs would need a backfill of existing rows, so it
was left for when there is a concrete need.

**SKU labels are derived, not identifiers.** SKUs get a read-only `label`
(e.g. "Moose T-Shirt — Black / Flat / Small", values in option order) so admin
pickers are readable. It is rebuilt whenever a SKU, its product's title or one
of its values' titles changes. SKUs created before labels existed can be
labelled with `pnpm backfill:skus`. APIs keep using SKU IDs.

Rule labels ("Client → Product (source, mode)") are derived the same way and
refreshed when a tenant or product is renamed. Both refreshes write the label
directly, without hooks: an older record that no longer passes validation is
relabelled rather than skipped, and rule history only shows real rule edits.

**Customer writes use the collection API.** There is no bespoke "upsert my
preferences" endpoint. Access control on the collection is the single place
that decides who may write what.

## Not done yet

- **Effective dates** (`effectiveFrom` / `effectiveTo`) on rules, so changes can
  be scheduled and past availability reconstructed.
- **Caching** of resolved availability, invalidated when rules or the catalog
  change. Each request currently loads and resolves from scratch.
- **Mapping the duplicate error outside REST.** Server code calling the Local
  API directly still sees the database's generic unique-value error if it loses
  a race; it can use `isDuplicateRuleError` to recognise it.
