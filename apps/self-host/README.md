# Rally self-host template

Two entry files for the same server: `src/worker.ts` for Cloudflare Workers
and `src/node.ts` for Node. Copy this folder, change what you need in the
configuration object, and take upgrades by updating `@rally/server`.

## What you need

- A Postgres database. Any provider works; run the migrations once with
  `DATABASE_URL=<url> pnpm --filter @rally/server migrate`.
- An OpenRouter API key. Every model call goes through it.
- One or more API keys of your own for your backend to send, and a 32-byte
  base64 key that encrypts MCP tokens at rest.

## On Cloudflare Workers

1. Create a Hyperdrive configuration for the database, with caching off:
   `wrangler hyperdrive create rally --connection-string=<url> --caching-disabled`,
   and put its id in `wrangler.jsonc`.
2. Set the placement region in `wrangler.jsonc` to the database's region.
3. Set the secrets: `wrangler secret put RALLY_API_KEYS`, `OPENROUTER_API_KEY`
   and `RALLY_CREDENTIAL_KEY`.
4. `pnpm deploy`.

Code Mode uses the `worker_loaders` binding. Remove it to run without Code
Mode; sessions that ask for it are then refused with `code_mode_unavailable`.

## On Node

Set `DATABASE_URL`, `RALLY_API_KEYS`, `OPENROUTER_API_KEY` and
`RALLY_CREDENTIAL_KEY` (see `.env.example` at the repository root), then
`pnpm dev:node`. Code Mode is not available on Node.

## Changing behavior

`createRallyServer` takes functions, not classes. Replace `staticKeys` with
your own `authenticate` to check keys your way, pass `usage` to send each
model call's cost to your billing, pass `beforeToolCall` to rewrite or refuse
tool calls, or pass your own `store` (it must pass
`storeGuarantees` from `@rally/server/store-suite`). See
[`docs/rally-server.md`](../../docs/rally-server.md).
