# Catalog grants and availability rules: architecture and trade-offs

How clients, organizations and locations are connected to the product catalog,
and why it is built this way. The README has the short version and the API.

## The problem

A location sells products. Which products, and which variants (SKUs) of them,
depends on decisions made at three levels of the tenant tree (client,
organization, location) by two kinds of people: IRC staff (contracts,
underwriting, regulation) and the client's own staff (store preferences).
An end user configuring a product at a location needs the options and values
that lead to a SKU that can actually be sold there, and nothing else.

Two separate questions decide that. A contract answers whether a client may
sell a product at all. Availability rules describe which variants remain
sellable at each location. The two have different owners and lifetimes, so
they are separate records: a **catalog grant** and an **availability rule**.

## The model

```mermaid
erDiagram
    CLIENTS ||--o{ ORGANIZATIONS : "has many"
    ORGANIZATIONS ||--o{ LOCATIONS : "has many"

    PRODUCTS ||--o{ PRODUCT_OPTIONS : "has many"
    PRODUCT_OPTIONS ||--o{ PRODUCT_OPTION_VALUES : "has many"
    PRODUCTS ||--o{ SKUS : "has many"
    SKUS }o--o{ PRODUCT_OPTION_VALUES : "composed of"

    CLIENTS ||--o{ CATALOG_GRANTS : "holds"
    PRODUCTS ||--o{ CATALOG_GRANTS : "covered by"

    CLIENTS |o--o{ AVAILABILITY_RULES : "client FK (nullable)"
    ORGANIZATIONS |o--o{ AVAILABILITY_RULES : "organization FK (nullable)"
    LOCATIONS |o--o{ AVAILABILITY_RULES : "location FK (nullable)"
    PRODUCTS ||--o{ AVAILABILITY_RULES : "product FK"
    AVAILABILITY_RULES }o--o{ PRODUCT_OPTION_VALUES : "optionValues"
    AVAILABILITY_RULES }o--o{ SKUS : "skus"

    CATALOG_GRANTS {
        int id PK
        string label "Auto-generated display label"
        int client_id FK "Unique together with product_id"
        int product_id FK "Unique together with client_id"
        string status "draft | active | archived"
    }

    AVAILABILITY_RULES {
        int id PK
        string label "Auto-generated display label"
        int client_id FK "Exactly one of client/org/location"
        int organization_id FK "Exactly one of client/org/location"
        int location_id FK "Exactly one of client/org/location"
        int product_id FK
        string source "internal | customer"
        string mode "allowOnly | exclude | block"
        string status "draft | active | archived"
        string uniqueKey UK "Non-null when active: scope|product|source|mode"
        string reason "Why the rule exists (explain mode)"
    }
```

A grant says "this client may sell this product". There is one per client and
product, managed by IRC staff, and it starts as a draft. Publishing a contract
is three steps:

1. Staff create the grant for the client and product. It starts as a draft.
2. Staff add any contract restrictions as internal rules, such as an allowed
   colour. Rules can exist before the grant is active, and do nothing until it is.
3. Staff activate the grant. Each location can now sell the SKUs that satisfy
   all applicable rules. Archiving the grant removes the product at every
   location and keeps the rules for a possible renewal.

A rule says "for this tenant and this product, narrow the sellable SKUs like
this". Three modes cover what is needed:

| Mode        | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| `allowOnly` | For each option it lists values for, the SKU's value must be one of them. If it lists SKUs, the SKU must be one of them. |
| `exclude`   | SKUs using any listed value, and listed SKUs, are removed.                               |
| `block`     | The product is not available at this tenant or below.                                    |

There is no "allow all" mode. Rules only narrow and the grant is what allows,
so a rule that removes nothing would be a row that does nothing; to lift a
restriction, archive or delete the rule.

## How availability is resolved

```mermaid
flowchart LR
    subgraph Actors["Actors & Consumers"]
        STAFF["IRC Staff (role: internal)"]
        CUST["Customer Users (role: customer, tenant-bound)"]
        USER["End Users, Partners & Checkout"]
    end

    subgraph Surface["Payload Access Control & /api/v1 Endpoints"]
        COLL["/api/catalogGrants & /api/availabilityRules + Admin UI (row-level RBAC)"]
        READ["GET /api/v1/locations/:id/products & /:handle"]
        VAL["POST /api/v1/locations/:id/products/:handle/validate"]
    end

    subgraph Engine["Pure Resolution Pipeline (src/availability)"]
        SVC["service.ts (unbounded batched loads, availabilityVersion)"]
        RES["resolve.ts (grant -> status -> intersection -> SKU-derived options)"]
    end

    subgraph Store["SQLite / PostgreSQL"]
        DB["Tenants + Catalog + CatalogGrants + AvailabilityRules (unique keys + versions)"]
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
+ grant + rules in, sellable SKUs and options out. It has no Payload or
database imports, so it is unit tested directly and could back other callers
(quote and bind, a GraphQL resolver, a background job) unchanged. The service
loads active grants through one loader (`src/availability/grants.ts`), which
customer catalog access also uses, so the storefront and access control agree
on what "entitled" means.

1. **Opt-in entitlement.** A product is available only under a client with an
   active catalog grant for it. Adding a product to the catalog never exposes
   it to existing clients, and rules never grant, so writing a restriction for
   a client that is not yet contracted cannot start sales.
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
    cannot list what other clients buy. "Entitled" means an active catalog
    grant and no active internal client block: the block wins, as it does in
    the resolver. So staff can suspend a client's sales with a block while
    the contract itself stays active.
  - Can manage: `customer` rules on their tenant and its descendants, for
    entitled products only, through the standard `/api/availabilityRules`
    API. If the grant is archived or the client is blocked, their rules
    for that product are hidden from them along with the product.
  - Can read the `reason` on customer rules they can see. Cannot see internal
    rules or their reasons (which may hold underwriting notes) or catalog
    grants, change the catalog or tenants, create users, or change their own
    role or tenant.
  - Cannot read grant or rule history (`/api/catalogGrants/versions`,
    `/api/availabilityRules/versions`). Payload checks history access
    separately from `read`, and old rule versions include internal rules, so
    history is staff-only.

Access is enforced in Payload access functions and hooks on the collections,
so it holds for the REST API, GraphQL and the admin panel alike. The public
`/api/v1/...` endpoints read as the system, but only ever return resolved
availability, never grants or rules.

Users created before roles existed have no role and are treated as internal
(they were all staff). The `role` field has no database default on purpose: a
default of `customer` would have turned every existing admin into a customer
when the column was added.

## Integrity

- **One grant per client and product.** A compound unique index on
  `(client, product)` gives staff one contract record to activate, archive and
  reactivate, rather than several that could disagree.
- **One active rule per tenant, product, source and mode.** Rules of different
  modes combine cleanly (an `allowOnly` and an `exclude` from the same author
  is fine), but two of the same kind would be confusing to edit. This is a
  unique `uniqueKey` column, filled by a hook and null for non-active rules, so
  concurrent writes cannot both succeed. A hook checks first to give a clear
  409; if a write races past it, the database rejects it and the REST API maps
  that error to the same 409.
- **Selections belong to the product.** Option values and SKUs on a rule must
  be part of the rule's product. `allowOnly` and `exclude` need at least one
  selection; `block` clears any.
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
    non-archived rule cannot be deleted or moved to another product;
  - an option that still has values cannot be deleted or moved to another
    product;
  - a product, client, organization or location that anything still points at
    (options, SKUs, child tenants, grants, rules including archived ones,
    customer users) cannot be deleted. The database would otherwise refuse with a raw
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
    API->>DB: Load tenant chain, active grant, active rules & product graph
    API->>Res: resolveAvailability(tenant, product, grant, rules)
    Res-->>API: Pruned options (locked/defaultValueId) + valid SKUs
    API-->>UI: 200 OK { options, skus, availabilityVersion }

    Note over UI: User configures options, and the UI cross-filters SKUs locally

    UI->>API: POST /api/v1/locations/:id/products/:handle/validate { skuId, availabilityVersion }
    API->>DB: Load tenant chain, active grant, active rules & product graph (current state)
    API->>Res: resolveAvailability(tenant, product, grant, rules)
    Res-->>API: Current valid SKUs + current availabilityVersion
    alt Product still sold at this location
        API-->>UI: 200 OK { valid, sku, availabilityVersion, availabilityChanged }
    else Product no longer sold here (or never existed)
        API-->>UI: 404 Not Found (no availabilityChanged)
        Note over UI: Treat as a failed validation: re-quote
    end
```

Grants, rules and the catalog change over time, but a quote is made at one
moment and bound later. Every response includes an `availabilityVersion`: a
hash of the grant and the rules that applied (id and last edit of each) and of
the SKUs that came out available. Store it with the quote and send it to
`validate` at bind time; `availabilityChanged: true` means the grant, a rule or
the catalog changed in between, for example a SKU or option value was archived.
Renaming a tenant or product only refreshes display labels and keeps the
grant's and rules' last-edit times, so it does not invalidate quotes.
Checkout must still check `valid`, even when it has no earlier version.

If the whole product stops being sold at the location between quote and bind
(blocked, grant archived, product archived), public `validate` answers
**404**, without `availabilityChanged`: the same answer as for a product that
never existed, so the API does not reveal which products exist. Checkout
clients must treat a 404 from `validate` as a failed validation and re-quote.
In the same way, a location that is not active, or whose organization or
client is not, gets the same 404 as an unknown location, so location IDs do
not reveal draft or archived locations.

## Decisions and trade-offs

**Three scope fields instead of one polymorphic relationship.** A polymorphic
`scope` field makes "exactly one tenant" part of the field itself. Three
nullable relationships need a hook to enforce that, but they are simpler to
query (`{ location: { in: [...] } }`), to index, to build the unique key from,
and to join from each tenant collection. The same pattern binds customer users
to their tenant.

**Grants are their own collection, not a kind of rule.** Keeping everything in
one rules table was the obvious alternative, and both ways of fitting the grant
into it have a flaw. If every internal client-level rule except `block` counted
as the grant, a rule written to *narrow* a client (say, "exclude Small") would
also *entitle* it if nothing else did, so staff could start sales by adding a
restriction. A dedicated `allowAll` mode avoids that, but it is a mode that
means "grant" at the client and nothing anywhere else. A separate collection
gives every row one meaning: grants allow, rules narrow. The cost is one more
record to create when publishing a contract, and two places to look for what
affects a client. In return, staff can stage restrictions before a launch,
suspend or renew the whole product with one write, and a grant can never be
created by accident while writing a restriction.

**Three modes instead of a richer rule language.** Option-level rules were left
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

**No migrations yet.** Like the starter, this relies on Payload's development
schema sync, which cannot upgrade a database created on `main`. New options
default to `draft`, so SQLite has to rebuild the `product_options` table, and the
rebuild fails on the table's existing handle index. Reviewers therefore start
from a fresh database. A real upgrade would use a reviewed Payload migration,
then run `pnpm backfill:skus` to label and key the existing SKUs.

**SKU labels are derived, not identifiers.** SKUs get a read-only `label`
(e.g. "Moose T-Shirt — Black / Flat / Small", values in option order) so admin
pickers are readable. It is rebuilt whenever a SKU, its product's title or one
of its values' titles changes. SKUs created before labels existed can be
labelled with `pnpm backfill:skus`. APIs keep using SKU IDs.

Rule labels ("Client → Product (source, mode)") and grant labels ("Harbour St
→ Moose T-Shirt") are derived the same way and refreshed when a tenant or
product is renamed. These refreshes write the label directly, without hooks:
an older record that no longer passes validation is relabelled rather than
skipped, and grant and rule history only show real edits. Grants created
before labels existed get one the next time they are saved.

**Customer writes use the collection API.** There is no bespoke "upsert my
preferences" endpoint. Access control on the collection is the single place
that decides who may write what.

## Not done yet

- **Effective dates** (`effectiveFrom` / `effectiveTo`) on grants and rules, so
  contract starts and ends and other changes can be scheduled, and past
  availability reconstructed.
- **Caching** of resolved availability, invalidated when grants, rules or the
  catalog change. Each request currently loads and resolves from scratch.
- **Mapping the duplicate error outside REST.** Server code calling the Local
  API directly still sees the database's generic unique-value error if it loses
  a race; it can use `isDuplicateRuleError` to recognise it.
