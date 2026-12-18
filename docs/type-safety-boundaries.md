# Type-safety boundaries

Rally keeps its compile-time contracts meaningful by keeping every deliberate
type escape local and easy to review. Values from outside the process are
parsed or checked at the boundary where they arrive, and a test double
implements the smallest capability its subject uses.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/contracts/src/api.ts` | The zod schemas for every request body the server accepts. |
| `packages/server/src/errors.ts` | `fromZodError`, which turns a rejected body into a named 400 ([naming a schema failure](naming-a-schema-failure.md)). |
| `packages/server/src/upstream.ts` | Checks each upstream event and response by hand before the rest of the server reads it. |

## How it works

A request body is parsed with its schema before use:
`ResponsesRequestSchema.safeParse` in `packages/server/src/responses.ts`, for
example, and `CreateSessionSchema.safeParse` in
`packages/server/src/sessions/routes.ts`. A failed parse throws through
`fromZodError`, so the caller learns which field was wrong.

Data from an upstream or an MCP server is checked before it is trusted.
`Upstream.responses` in `upstream.ts` refuses an event that is not JSON or has
no string `type`, and `Upstream.decisions` refuses a body that is not an
object. Where a shape is only partly known, the code reads each field with a
type check (`readUsage` in `upstream.ts`, the answer checks in
`addressing.ts`) rather than asserting the whole object.

Rows the server wrote to its own Postgres tables are typed at the `query<T>`
call, not parsed.

A test double implements the narrow interface its subject consumes, and uses
`satisfies` or `implements` against that interface. A return-type change on a
method the subject uses then fails the double at compile time.

## Invariants

- **Production code does not use `as unknown as`.** It lets an SDK, protocol,
  or wire shape change compile cleanly and fail only at runtime. The one
  instance today is in `packages/server/src/sse.ts`, where `TextDecoderStream`
  is cast to the `TransformStream` type `pipeThrough` expects.
- **Unknown outside data is parsed or checked before use.** A type assertion is
  not validation. Without the check, a malformed body or upstream event reaches
  code whose branches assume a valid shape.
- **Test doubles target the smallest consumed capability.** Casting a partial
  object to a broad client lets a missing method hide a changed return type.

None of these has a lint rule today. `eslint.config.mjs` carries only the
standard TypeScript rules, so review is the guard.

## Boundary

This document owns how code may claim that a value has a type. It does not own
the schemas themselves, which belong to `@rally/contracts` and the module that
uses them. Ordinary narrowing, and a single `as` after a runtime check, remain
allowed. Generated declarations and applied migrations are outside the policy.

## Failure modes and limits

A field read with a type check falls back to a default when the upstream sends
something else. That keeps a request alive, and it can hide drift in the
upstream's shape, so a default that touches money says so: `readUsage` uses
zero for a missing `cost` but sets `cost_missing`, which the server logs as
`rally_cost_missing`. Where a wrong value would cost money or authority, parse
with a schema and fail by name.

## Testing

`pnpm typecheck` proves that each double still matches the interface it claims.
`apps/platform/test/platform.test.ts` sends a malformed body and asserts the
field named in the 400. The server suites assert named 400s for refused tools
and fields; "names a rejected field without echoing a key the caller chose" in
`packages/server/test/sessions.test.ts` goes through `fromZodError`.

## Changelog

The earlier entries described the deleted product and are in git history.
