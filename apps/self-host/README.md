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

Rally cannot reach an MCP server that is itself a Worker on the same
account's `workers.dev`: Cloudflare does not let one Worker `fetch` another
on the same zone. The turn lists no tools from it and logs
`rally_mcp_list_failed`. Give that server a custom domain on another zone.

## Post-quantum TLS

Every hop is TLS, and Rally pins no TLS version or key-exchange group, so each
runtime's default applies. Those defaults offer the hybrid post-quantum key
exchange `X25519MLKEM768`, which protects traffic recorded today from being
decrypted by a quantum computer later:

- **Node** offers it from 22.20, the first 22.x release with OpenSSL 3.5. Run
  the newest 22.x or later.
- **Cloudflare Workers** offer it on inbound requests and on `fetch()` to any
  origin that supports it. Hyperdrive's own link to your database is not yet
  post-quantum; that part is Cloudflare's to finish.
- **Your Postgres** negotiates it only if its server allows it. A managed
  provider may do so already. On Postgres 18 you run yourself, built against
  OpenSSL 3.5 or later, set
  `ssl_groups = 'X25519MLKEM768:X25519:prime256v1'`; keep the classical groups
  so older clients still connect.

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

Sessions compact only when `RALLY_COMPACT_AT` is set, on either runtime: a
share of the model's context window in (0, 1], such as `0.8`. Past it, a turn
that answered has the transcript summarized before it is released. Unset,
sessions never compact, and a long one fails once it outgrows the model's
context. The template leaves it unset; the number is yours to choose.
