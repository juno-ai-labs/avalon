# Coding practices and style

This document owns repository-wide coding rules that are broader than one
module and narrower than the quality gates in [`AGENTS.md`](../AGENTS.md). Read
it before adding a dependency pattern, changing a package boundary, or adding a
lint rule.

## Imports are static

Use static `import` declarations. Do not use dynamic `import()` in production
code, tests, or repository scripts. The one exception is a test of a module that
reads its environment when it loads, such as a Next.js route in
`examples/web-chat`: the test sets the environment first, then imports.

Static imports keep the whole dependency graph visible to TypeScript, the
bundler, lint, reviewers, and Wrangler before anything runs. A dependency must
not become resolvable only because a request, a test branch, or a script path
happened to run. If two graphs must start independently, make that a real
process or deployment boundary with a typed contract, not a module loaded from
a request handler.

In practice:

- Optional behavior is chosen by ordinary control flow over statically
  imported code, or by an adapter the caller passes in. `createRallyServer`
  takes `authenticate`, `store` and `usage` as options rather than loading
  them.
- Tests isolate state through factories and dependency injection, not
  cache-busting imports.
- A dependency that only exists in one runtime belongs in a separate entry
  point for that runtime. `packages/server/src/node.ts` and
  `apps/platform/src/node.ts` are the Node entry points, and `migratePostgres`,
  which reads the migrations from disk, has its own export,
  `@rally/server/migrate`.

## Boundaries stay typed

Cross-package and cross-service inputs and outputs use an exported TypeScript
contract. Parse again where the boundary accepts outside or independently
versioned data. Do not trade an import cycle for an untyped `fetch`, `unknown`
payloads, or duplicated interfaces. Put a shared contract in the lowest layer
both sides can import without importing an implementation: for the wire, that
is `@rally/contracts`. [`type-safety-boundaries.md`](type-safety-boundaries.md)
covers type escapes.

## Construct zod object modes directly

In production code a Worker reaches (`apps/self-host`, `apps/platform`, and
the packages they import), build an object's unknown-key mode directly:

- `z.strictObject(shape)`, not `z.object(shape).strict()`;
- `z.looseObject(shape)`, not `z.object(shape).passthrough()` or
  `z.object(shape).loose()`.

The direct constructors validate the same way without first building a default
object schema and then deriving a second one, which is work every isolate pays
at startup. The rule covers only chains that start at `z.object()`. A mode
change on an existing or derived schema is a different operation and stays
explicit. `@rally/contracts` follows it today (`McpToolSchema`,
`ParticipantSchema`).

## Enforcement

A repository-wide rule should get a mechanical check when its syntax can be
found without false positives. `eslint.config.mjs` holds only the standard
JavaScript and TypeScript rules today, so the rules above are kept by review.
A change that adds a lint rule for one of them registers it there and records
it here.

## Changelog

The earlier entries described the deleted product and are in git history.
