# Claude Code

This project uses the Payload CMS skill at `.claude/skills/payload/`.
Start with `.claude/skills/payload/SKILL.md` for a quick reference, then see `.claude/skills/payload/reference/` for detailed docs.

## Project Context

@PROJECT_CONTEXT.md

## Naming Conventions

- Never use generic `id` or `:id` in custom routes, variables, function parameters, test helpers, or JSON responses.
- Always use explicit collection-prefixed identifiers: `organizationId`, `locationId`, `productId`, `optionId`, `optionValueId`, `skuId`, `locationSkuId`.

## Architecture & Scope Rules

- **Stack:** Payload CMS v3 + Next.js App Router + SQLite.
- **Bridge Collection:** Use `LocationSkus` (`slug: 'locationSkus'`) to map `locations` to `skus` with composite uniqueness validation on `(location, sku)`.
- **Locations & Skus:** Keep `Locations` and `Skus` schemas unchanged (do not add virtual `join` fields, stored label fields, or inventory `onHand` fields); only `beforeDelete` cascade hooks that clean up dependent `locationSkus` rows are permitted.
- **Catalog Filtering:** Omit unavailable options/option values completely from responses (never return greyed-out or disabled items). Only include active records (`status: 'active'`).
- **Custom Endpoints:** Place endpoint handlers in `src/endpoints/` and attach them to their corresponding collection config.
- **Relationship ID Extraction:** Relationship fields in Payload v3 hooks and query results can arrive as either a raw ID (`number` / `string`) or a populated object (`{ id, ... }`). Always normalize before comparing or returning (`typeof val === 'object' && val !== null ? val.id : val`).
- **Access Control:** Mirror the existing `access` configuration from `Locations.ts` / `Skus.ts` on new collections (`LocationSkus`) and custom endpoints so unauthenticated/frontend requests behave consistently.
- **Seed Idempotency:** Always check if a record exists (`find` before `create`) when adding seed data so re-running the seed script never crashes on uniqueness validation.

## Testing Standards

Structure all integration and unit test suites into explicit `describe` blocks covering three required layers:

1. **Happy Path:** Standard valid inputs producing expected `200` responses, complete data shapes, and explicit prefixed IDs (`locationId`, `skuId`, etc.).
2. **Sad Path (Negative Cases):** Invalid inputs, malformed parameters (`400`), missing/non-existent records (`404`), and constraint violations (`ValidationError` on duplicates or missing required fields).
3. **Edge Cases:**

- **Empty/Boundary States:** Valid active location with zero assigned SKUs (`products: []`), or a product with multiple options where only one SKU is assigned.
- **Status Combinations:** Inactive (`draft` / `archived`) parent products, options, option values, SKUs, or `LocationSku` bridge rows must be excluded.
- **Isolation & Deduplication:** SKUs from Location B never leak into Location A; multiple SKUs under the same product group under one product object without duplicates.

## Development Workflow & Verification

- **Strict TDD:** Always write failing integration tests (**Red**) before writing implementation code (**Green**).
- **Type Generation:** Run `pnpm generate:types` (or `npm run generate:types`) after any collection schema change.
- **Fast Verification (Every Task):** Run the integration test suite (`pnpm test:int` / `npm run test:int`), TypeScript check (`npx tsc --noEmit`), and linter (`pnpm lint` / `npm run lint`).
- **Builds:** Do not run full Next.js production builds (`pnpm build` / `npm run build`) during intermediate TDD tasks unless explicitly requested.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
