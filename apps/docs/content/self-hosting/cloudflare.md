---
title: Cloudflare Workers
description: Deploy to Workers for Code Mode and no servers to look after.
---
You need a Cloudflare account that has Worker Loader, or you can [leave out Code Mode](#run-without-code-mode). Run these commands from the repository, after `pnpm install --frozen-lockfile`.

## Create the tables

A Worker does not apply migrations. Run them from your machine, now and before each upgrade.

```bash title="Terminal"
DATABASE_URL="postgres://..." pnpm --filter @rally/server migrate
```

## Pick the region

A turn makes several trips to the database, so run the Worker beside it. Set the database's region in `apps/self-host/wrangler.jsonc`.

```json title="wrangler.jsonc"
"placement": { "region": "aws:us-east-1" }
```

## Connect to Postgres

**Directly.** Set `DATABASE_URL` as a secret in the next step. Each request opens its own connection, which costs a few trips to the database.

**With Hyperdrive.** Cloudflare keeps warm connections beside the database, which is faster. Create one with caching off, because a cached read would show a session's old state.

```bash title="Terminal"
cd apps/self-host
pnpm exec wrangler hyperdrive create rally \
  --connection-string="postgres://..." --caching-disabled
```

Then uncomment the `hyperdrive` block in `wrangler.jsonc` and put in the id. Rally uses it in place of `DATABASE_URL`.

## Set the secrets

```bash title="Terminal, in apps/self-host"
pnpm exec wrangler secret put RALLY_API_KEYS
pnpm exec wrangler secret put OPENROUTER_API_KEY
pnpm exec wrangler secret put RALLY_CREDENTIAL_KEY
pnpm exec wrangler secret put DATABASE_URL   # not with Hyperdrive
```

## Deploy

```bash title="Terminal, in apps/self-host"
pnpm run deploy
```

Use `pnpm run deploy`. Plain `pnpm deploy` is another command.

Next, [check that it works](/docs/self-hosting#check-that-it-works).

## Run without Code Mode

[Code Mode](/docs/code-mode) uses the `worker_loaders` binding. Remove it from `wrangler.jsonc` to run without. Sessions that ask for Code Mode are then refused with `code_mode_unavailable`.

## Know these limits

- **MCP servers on the same account.** A Worker cannot call another Worker on the same account's `workers.dev`. The turn runs without its tools and logs `rally_mcp_list_failed`. Give that MCP server a custom domain on another zone.
- **Callers that leave.** Workers keep a request alive for 30 seconds after its caller has gone. A model call that takes longer is cut off, and Rally does not record its cost.
