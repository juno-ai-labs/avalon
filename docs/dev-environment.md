# Development environment

How to run Rally locally: install, start Postgres, migrate, and run the server
on Node, on Workers, and as the hosted platform. Also what the quality gates
cache.

AI coding agents: read this at the start of every session, before running a
setup or server command. If a step here has drifted from reality, fix the step
in the same change rather than working around it.

## Prerequisites

- **Node.js 22.20 or newer.** 22.20 is the first 22.x release that bundles
  OpenSSL 3.5, whose TLS offers post-quantum key exchange by default; see
  [the server's trust model](rally-server.md#security-and-trust-model).
- **pnpm 11.13.1**, pinned by `packageManager`. Run `corepack enable` once and
  Corepack honors the pin.
- **Postgres 16 or newer** installed locally, for `pnpm db:start`. The script
  finds it through `pg_config`, or under `/usr/lib/postgresql`. You can instead
  point `DATABASE_URL` at a Postgres you run yourself.

## Quick start

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm db:start                  # prints postgres://postgres@127.0.0.1:54329/postgres
cp .env.example .env.local     # then fill in the blanks
pnpm db:migrate
pnpm dev:node
```

Each step is explained below. Wrangler and Miniflare come from the lockfile;
nothing is installed globally.

## 1. Start Postgres

`pnpm db:start` runs `scripts/local-postgres.mjs`. It creates a cluster on first
use in `$TMPDIR/rally-postgres`, with trust auth, listening on 127.0.0.1 port
54329, and prints its connection string. `RALLY_PG_DIR` and `RALLY_PG_PORT` move
it. Postgres refuses to run as root, so as root the script runs it as the
`postgres` user. `pnpm db:stop` stops it.

The tests start the same cluster themselves when `DATABASE_URL` is unset, so
this step is only needed to run a server.

## 2. Configure `.env.local`

`.env.example` lists every setting the Node entries read:

| Variable | What it is |
| --- | --- |
| `DATABASE_URL` | The Postgres to use. The example already points at the `pnpm db:start` cluster. |
| `RALLY_API_KEYS` | Comma-separated keys your backend sends as `Authorization: Bearer <key>`. |
| `OPENROUTER_API_KEY` | The upstream for every model call. Needed only for a real turn. |
| `RALLY_CREDENTIAL_KEY` | 32 random bytes, base64. Encrypts MCP tokens at rest. |
| `RALLY_ALLOW_PRIVATE_MCP` | `true` only when your MCP servers are on private addresses beside Rally. |
| `RALLY_COMPACT_AT` | A share of the model's context window, in (0, 1], at which a session compacts. Unset, sessions never compact. See [the server](rally-server.md#how-a-session-compacts). |

`.env.local` is gitignored. The Node scripts (`pnpm db:migrate`,
`pnpm dev:node`, `pnpm dev:platform`, and the platform's `migrate`) load it with
`tsx --env-file-if-exists=../../.env.local`. A variable already set in the shell
wins over the file, and a missing file is not an error.

## 3. Migrate

`pnpm db:migrate` applies `packages/server/migrations/` to `DATABASE_URL`. The
platform has its own tables on top: run `pnpm --filter @rally/platform migrate`
before `pnpm dev:platform`. It applies the store's migrations and then the
platform's. Both are idempotent.

## 4. Run the server on Node

`pnpm dev:node` runs `apps/self-host/src/node.ts`. It listens on `PORT`,
default 8787. Code Mode needs the Worker Loader, so it is absent on Node; use
step 5 to try it.

```bash
curl -s http://127.0.0.1:8787/health      # ok
curl -s -X POST http://127.0.0.1:8787/v1/sessions \
  -H "authorization: Bearer <one of RALLY_API_KEYS>" -H 'content-type: application/json' \
  -d '{"agent":{"model":"deepseek/deepseek-v4.1-flash-1214"},"participants":[{"id":"p_maya","name":"Maya"}]}'
```

Creating a session needs only the database. A turn calls OpenRouter, so it needs
a real `OPENROUTER_API_KEY`. `OPENROUTER_BASE_URL` points the server at another
upstream.

## 5. Run the server on Workers locally

```bash
pnpm dev
```

`pnpm dev` runs `wrangler dev` in `apps/self-host` against its `wrangler.jsonc`:
the Worker at `src/worker.ts` and a Worker Loader, so Code Mode runs here. The
template's Hyperdrive binding is commented out, so the Worker reaches Postgres
through `DATABASE_URL`.

`wrangler dev` does not read `.env.local`. Its secrets go in
`apps/self-host/.dev.vars`, which is gitignored, one `KEY=value` per line:
`DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres`, `RALLY_API_KEYS`,
`OPENROUTER_API_KEY`, `RALLY_CREDENTIAL_KEY`, and
`RALLY_ALLOW_PRIVATE_MCP=true` if your MCP servers are on private addresses. For
a quick check, `pnpm dev -- --var RALLY_API_KEYS:<key>` sets one without a file.

To try the Hyperdrive path, uncomment the binding: in local mode it connects
straight to its `localConnectionString`, the local cluster. Wrangler refuses a
Hyperdrive connection string with no password (`You must provide a password`),
so that string carries `postgres`; the local cluster uses trust auth and
accepts any password.

Wrangler also listens on 8787 by default. To run it beside `pnpm dev:node`, pass
`--port` and `--inspector-port`.

## 6. Run the platform

```bash
pnpm --filter @rally/platform migrate
pnpm dev:platform
```

`pnpm dev:platform` runs `apps/platform/src/node.ts`: the same server with
accounts, API keys, the credit ledger, and Stripe, plus the console's static
files from `apps/console/public`. It listens on `PORT`, default 8788, and the
console is at its root. It reads `DATABASE_URL`, `OPENROUTER_API_KEY`, and
`RALLY_CREDENTIAL_KEY` from `.env.local`. Purchases stay off until
`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are set;
`apps/platform/src/config.ts` lists them. Email is Cloudflare Email Service's
Workers binding, so on Node no link is mailed and an account cannot confirm
its email, which buying needs. Confirm one by hand:
`UPDATE rally_accounts SET email_verified_at = 0 WHERE email = '<email>'`.

It also builds the documentation site and serves it at `/docs/`. After editing
a page, run `pnpm docs:site` and reload: the server reads the files from disk.

## What cannot be verified locally

- **A real model turn without a key.** With `OPENROUTER_API_KEY` blank, a turn
  fails at the upstream. The tests use `FakeUpstream` instead; see
  [`testing.md`](testing.md).
- **Stripe Checkout end to end.** The webhook needs a public HTTPS URL. The
  platform test covers it with `FakeStripe`.
- **Hyperdrive itself, placement, and deploys.** Local mode connects straight to
  Postgres, and a deploy needs Cloudflare credentials.

## Quick reference

| Task | Command |
| --- | --- |
| Install | `pnpm install --frozen-lockfile` |
| Start / stop local Postgres | `pnpm db:start` / `pnpm db:stop` |
| Migrate the store | `pnpm db:migrate` |
| Migrate the platform | `pnpm --filter @rally/platform migrate` |
| Server on Node | `pnpm dev:node` |
| Server on Workers | `pnpm dev` (see [step 5](#5-run-the-server-on-workers-locally) for `.dev.vars`) |
| Platform on Node | `pnpm dev:platform` |
| Lint / typecheck / build | `pnpm lint`, `pnpm typecheck`, `pnpm build` |
| Tests | `pnpm test`, `pnpm test:scripts` |
| Build the documentation site | `pnpm docs:site` |
| Site pages that carry the Markdown you changed | `pnpm docs:mirrors` |
| Docs heading check | `pnpm docs:check` |
| Lint, ignoring the cache | `pnpm lint:fresh` |

`pnpm build` runs `wrangler deploy --dry-run` for `apps/self-host` and
`apps/platform`, which bundles each Worker into its `dist/` without deploying.
Which tests to run for a change is in
[`testing.md`](testing.md#how-much-to-run).

## Quality gate caches

`pnpm lint` and `pnpm typecheck` both cache. Both caches are gitignored and CI
checks out fresh, so neither changes what CI proves. At the tree's current size
both are fast: measured locally, `pnpm lint` took about 2s cold and under
1s warm, and a warm `pnpm typecheck` about 4s.

| Gate | Cache |
| --- | --- |
| `pnpm lint` | `.eslintcache` at the root |
| `pnpm typecheck` | `*.tsbuildinfo` beside each package's tsconfig (`incremental` in `tsconfig.base.json`) |

**The typecheck cache is sound.** TypeScript records the module graph it
resolved, so editing a signature in `packages/contracts` re-checks every
package that uses it.

**The ESLint cache is not, in one way.** It keys on each file's contents and
the config, not on code the config imports. A custom rule kept in its own
file is not part of the cache key, so changing it leaves every cached verdict
in place. **Run `pnpm lint:fresh` after changing a rule.** No custom rule and no
type-aware rule exists today, so the gap is closed for now; it opens with the
first one.

**Both caches are per checkout, not per session.** Two sessions running the gates
in one clone write the same files without locking. The usual result is a
discarded cache and a slower run. The bad one is a `tsbuildinfo` that parses but
describes a graph that never existed, so `tsc` skips files it should re-check.
Give a second session its own worktree.

## Capturing command output

Write the full output of tests, typecheck, lint, migrations, and server startup
to a file rather than reading it through a truncating pipe, as
[`AGENTS.md`](../AGENTS.md#capturing-command-output) requires:

```bash
pnpm test 2>&1 | tee /tmp/test.log
```

## Working in a second checkout or worktree

`node_modules`, `.env.local`, and `apps/self-host/.dev.vars` are ignored by Git
and not carried across, so a new checkout needs the quick start again. The local
Postgres cluster is shared by every checkout on the machine. That is fine for
running servers, but not for tests: each package's test database is named after
the package, so two checkouts running the same package's tests against one
cluster drop each other's database. Give the second one its own cluster:

```bash
export RALLY_PG_PORT=54330 RALLY_PG_DIR=/tmp/rally-postgres-2
pnpm db:start
```

Then set `DATABASE_URL` to the URL it prints, in the shell for tests and in that
checkout's `.env.local` for servers.

ESLint ignores nested `.claude/worktrees/` checkouts; each runs its own gates.
