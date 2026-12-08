# IRC Engineering Interview repo

This template comes configured with the bare minimum to get started on anything you need.
We are using [Payload CMS](https://github.com/payloadcms/payload) as the basis for this
interview project to provide a basic framework.

## The Task

Build the data model or models that connect the organization side of the application
(clients, organizations, and locations) to the product catalog (products, options,
option values, and SKUs). Add an API endpoint or endpoints that provide the connected
data to an end user.

Use the existing collections and sample data as a starting point. Decide how the
connection should work and what the API should return.

## Quick Start - local setup

To spin up this project locally, follow these steps:

### Clone

You'll want to have standalone copy of this repo on your machine. If you've already cloned
this repo, skip to [Development](#development).

### Development

1. First [clone the repo](#clone) if you have not done so already
2. `cd my-project && cp .env.example .env` to copy the example environment variables.
3. `pnpm install && pnpm dev` to install dependencies and start the dev server. The
   SQLite database (`product-configurator-interview.db`) is created on first start.
4. open `http://localhost:3000` to open the app in your browser. Follow the on-screen
   instructions to login and create your first admin user.
5. `pnpm run seed` after you've set up your admin user to seed initial data.

### Submission

Submit a pull request to this repo with a short summary of your approach. We'll discuss
the rest in person as a follow-up.

## How it works

The Payload config is tailored specifically to the needs this interview. It is
pre-configured in the following ways:

### Collections

See the Payload [Collections docs](https://payloadcms.com/docs/configuration/collections)
for details on how to extend this functionality.

- #### Clients

  In a B2B2C relationship, clients are the direct customers of the business. They have a
  name and sub-groupings called Organizations.

- #### Organizations

  Organizations are arbitrary groupings of locations, usually tied to a Client's business
  structure.

- #### Locations

  Locations are similar to stores or venues, this is where the product is being provided.

- #### Products

  The ecommerce product being sold. Examples: insurance coverage or a t-shirt.

- #### Product Options

  Defines an option for a product, such as size or colour.

- #### Product Option Values

  Defines a specific value of a product option. For example, values for a "colour" product
  option could be "red" or "black", and values for a size option could be "small" or
  "medium".

- #### SKUs

  The individual variants of a product, a unique combination of product option values of
  all of a product's options.

- #### Users (Authentication)

  Users are auth-enabled collections that have access to the admin panel.

- #### Media

  This is the uploads enabled collection. It features pre-configured sizes, focal point
  and manual resizing to help you manage your pictures.


## Solution: availability rules

Tenants are connected to the catalog by **availability rules**
(`src/collections/AvailabilityRules.ts`). A rule targets exactly one client,
organization or location, one product, and has a `source` (`internal` for IRC
staff, `customer` for the client's own preferences) and a `mode`:

| Mode        | Effect                                                                 |
| ----------- | ---------------------------------------------------------------------- |
| `allowAll`  | The grant: entitles the client to the product. Internal client-level rules only. |
| `allowOnly` | For each option it lists values for, SKUs must use one of them; and/or SKUs must be in its SKU list. |
| `exclude`   | Removes SKUs that use any listed value, and any listed SKU.            |
| `block`     | Product is not available here or below.                               |

How availability is worked out (`src/availability/resolve.ts`, a pure function):

1. A product is only available under a client with an active **internal
   client-level `allowAll` rule** (the grant) for it, and while the client,
   organization, location and product are all active. New products never leak
   to existing clients, and restricting rules never grant, so writing a
   restriction can never start sales.
2. Every active rule on the location's client, organization and location applies,
   and a SKU must pass all of them. Rules only remove SKUs, so a lower tier or a
   customer can never widen what IRC allowed, and rule order does not matter.
3. Options and values are derived from the SKUs that survive, so the
   configurator never offers a value that leads to no SKU. An option with only
   one value left comes back as `locked`, with that value as `defaultValueId`.

Databases seeded before this change may have a client whose only internal
client-level rule for a product is an `allowOnly` or `exclude`. That rule no
longer grants, so add an `allowAll` grant for the client, or the product stops
being sold there. A fresh `pnpm run seed` already includes the grants.

Only one active rule may exist per tenant, product, source and mode. This is
enforced by a unique database column, not just a hook.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design decisions and trade-offs.

### Who can do what

Users have a `role`. `internal` users manage everything. `customer` users are
bound to one client, organization or location: they can read that part of the
tenant tree and create, edit and delete their own `customer` rules within it,
through the standard `/api/availabilityRules` API. They can read only the
products their client is entitled to, with those products' options, values and
SKUs, and only write rules for those products. They cannot see internal rules,
edit the catalog or tenants, or change their own role.

### API for end users

| Endpoint | Returns |
| --- | --- |
| `GET /api/v1/locations/:locationId/products` | Products the location can sell, with SKU and option counts. |
| `GET /api/v1/locations/:locationId/products/:productHandle` | Available options and values, the SKU matrix, and an `availabilityVersion`. |
| `POST /api/v1/locations/:locationId/products/:productHandle/validate` | `{ skuId, availabilityVersion? }` → whether the SKU can be sold, and `availabilityChanged` if anything changed since `availabilityVersion`. |

These endpoints are public and return only resolved availability. A product that
exists but is not sold at the location gets the same 404 as one that does not
exist. Internal users can add `?explain=true` to see which rule removed what,
and why.

`availabilityVersion` is a hash of the rules that applied and of the SKUs that
came out available. Store it with a quote and send it back at bind time to find
out whether a rule or the catalog changed in between (for example, a SKU or
option value was archived).

If the whole product is no longer sold at the location by bind time, `validate`
returns **404** rather than `availabilityChanged` (see above). Checkout clients
should treat a 404 from `validate` as a failed validation and re-quote.

### Tests

`pnpm test:int` runs against a throwaway database in `.vitest/`, so it never
touches your development database.

## Questions

If you have any issues or questions, please reach out to your interview coordinator.
