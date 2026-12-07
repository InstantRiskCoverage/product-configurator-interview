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

```
Client ─┬─ Organization ─┬─ Location          Product ─┬─ Option ── Value
        │                │                             └─ SKU (one value per option)
        └────────────────┴──────┐                          ▲
                                ▼                          │
                      AvailabilityRule ── product, optionValues, skus
                        client | organization | location   (exactly one)
                        source: internal | customer
                        mode:   allowAll | allowOnly | exclude | block
                        status: draft | active | archived
```

A rule says "for this tenant and this product, narrow the sellable SKUs like
this". Four modes cover what is needed:

| Mode        | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| `allowAll`  | No narrowing. As an internal client rule, this is the entitlement.                       |
| `allowOnly` | For each option it lists values for, the SKU's value must be one of them. If it lists SKUs, the SKU must be one of them. |
| `exclude`   | SKUs using any listed value, and listed SKUs, are removed.                               |
| `block`     | The product is not available at this tenant or below.                                    |

## How availability is resolved

`src/availability/resolve.ts` is a pure function: tenant chain + product graph
+ rules in, sellable SKUs and options out. It has no Payload or database
imports, so it is unit tested directly and could back other callers (quote
and bind, a GraphQL resolver, a background job) unchanged.

1. **Opt-in entitlement.** A product is available only under a client with an
   active internal client-level rule for it. Adding a product to the catalog
   never exposes it to existing clients.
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
  - Can read: their tenant, its ancestors (read-only) and its descendants.
  - Can manage: `customer` rules on their tenant and its descendants, through
    the standard `/api/availabilityRules` API.
  - Cannot see internal rules (their `reason` may hold underwriting notes),
    change the catalog or tenants, create users, or change their own role or
    tenant.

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
- **Nothing is silently capped.** Every load uses `pagination: false` with no
  limit. A truncated rule list would make *more* SKUs available, so the system
  must never drop rules to save a query.

## Quotes and binding

Rules and the catalog change over time, but a quote is made at one moment and
bound later. Every response includes an `availabilityVersion`: a hash of the
rules that applied (id and last edit) and of the SKUs that came out available.
Store it with the quote and send it to `validate` at bind time;
`availabilityChanged: true` means a rule or the catalog changed in between,
for example a SKU or option value was archived.

## Decisions and trade-offs

**Three scope fields instead of one polymorphic relationship.** A polymorphic
`scope` field makes "exactly one tenant" part of the field itself. Three
nullable relationships need a hook to enforce that, but they are simpler to
query (`{ location: { in: [...] } }`), to index, to build the unique key from,
and to join from each tenant collection. The same pattern binds customer users
to their tenant.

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
