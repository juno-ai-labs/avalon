# Rally self-host template

The Rally server, ready to run on your own infrastructure in one of three
ways: a Docker container on any host (Railway and Render are walked through
below), Node on a machine of your own, or Cloudflare Workers. All three run
the same server from `@rally/server`; only Workers has Code Mode, which needs
Cloudflare's Worker Loader. Copy this folder, change what you need in the
configuration object (`src/node.ts`, `src/worker.ts`), and take upgrades by
updating `@rally/server`.

## What you need

- **A Postgres database**, version 14 or newer, from any provider. Rally
  reaches it with a connection string, `DATABASE_URL`.
- **An OpenRouter API key** (`OPENROUTER_API_KEY`). Every model call goes
  through it.
- **API keys of your own** (`RALLY_API_KEYS`, comma-separated): what your
  backend sends as `Authorization: Bearer <key>`. Any long random strings.
- **A credential key** (`RALLY_CREDENTIAL_KEY`): 32 random bytes, base64. It
  encrypts the MCP tokens people bring. Keep it: tokens stored under one key
  cannot be read with another.

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # RALLY_CREDENTIAL_KEY
node -e "console.log('rk_' + require('crypto').randomBytes(24).toString('hex'))" # one API key
```

Optional: `RALLY_COMPACT_AT` (when long sessions are summarized; see
`.env.example`) and `RALLY_ALLOW_PRIVATE_MCP=true` (only when your MCP servers
are on private addresses beside Rally).

## With Docker

The `Dockerfile` at the repository root builds the server for Node. Each time
the container starts it applies the database migrations, which is safe with
several replicas, then serves on `$PORT` (8787 if unset). `GET /health`
answers `ok`. On SIGTERM it stops taking requests and lets running turns
finish before it exits, so give the host a shutdown grace period at least as
long as your longest turn.

```sh
docker build -t rally .
docker run -p 8787:8787 -e DATABASE_URL=... -e RALLY_API_KEYS=... \
  -e OPENROUTER_API_KEY=... -e RALLY_CREDENTIAL_KEY=... rally
```

### On Railway

1. Fork this repository, then in Railway create a project from it. Railway
   finds the root `Dockerfile` and builds it.
2. Add a PostgreSQL database to the project.
3. In the Rally service's variables, set `DATABASE_URL` to
   `${{Postgres.DATABASE_URL}}` (a reference to the database's own URL), and
   set `RALLY_API_KEYS`, `OPENROUTER_API_KEY` and `RALLY_CREDENTIAL_KEY`.
   Railway sets `PORT` itself.
4. Under the service's networking settings, generate a public domain, and set
   the health check path to `/health`.
5. For a redeploy that lets running turns finish, set
   `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` to the grace period you want.

### On Render

1. Fork this repository. In Render, create a PostgreSQL database, then a new
   Web Service from your fork with the Docker runtime; Render finds the root
   `Dockerfile`.
2. Set `DATABASE_URL` to the database's internal connection string, and set
   `RALLY_API_KEYS`, `OPENROUTER_API_KEY` and `RALLY_CREDENTIAL_KEY`. Render
   sets `PORT` itself.
3. Set the health check path to `/health`. Render's shutdown grace period
   (`maxShutdownDelaySeconds`) is how long a running turn may take to finish
   during a deploy.

Put the database and the server in the same region: a session turn makes
several round trips to the database.

## On Node, without Docker

Node 22.20 or newer and the pnpm version in the root `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm --filter @rally/self-host build:node   # one bundle in dist/node
pnpm --filter @rally/self-host start        # applies migrations, then serves
```

`start` reads its settings from the environment. While you work on Rally
itself, `pnpm dev:node` at the root runs the source directly with
`.env.local`.

## On Cloudflare Workers

Workers runs Code Mode as well. It reaches Postgres one of two ways:

- **Directly**, with `DATABASE_URL` as a secret. Nothing else to set up. Each
  request opens its own connection, paying the TCP, TLS and login round trips
  to the database.
- **Through Hyperdrive**, which keeps warm connections beside the database
  and skips those round trips. Create one with caching off (a cached read
  would serve a session's old state):
  `wrangler hyperdrive create rally --connection-string=<url> --caching-disabled`,
  and uncomment the `hyperdrive` block in `wrangler.jsonc` with its id. When
  the binding is there, Rally uses it instead of `DATABASE_URL`.

Then:

1. Apply the migrations from your machine:
   `DATABASE_URL=<url> pnpm --filter @rally/server migrate`.
2. Set the placement region in `wrangler.jsonc` to the database's region.
3. Set the secrets: `wrangler secret put RALLY_API_KEYS`, `OPENROUTER_API_KEY`,
   `RALLY_CREDENTIAL_KEY`, and `DATABASE_URL` unless you use Hyperdrive.
4. `pnpm run deploy` (plain `pnpm deploy` is a pnpm command of its own).

Code Mode uses the `worker_loaders` binding. Remove it to run without Code
Mode; sessions that ask for it are then refused with `code_mode_unavailable`.

Rally cannot reach an MCP server that is itself a Worker on the same
account's `workers.dev`: Cloudflare does not let one Worker `fetch` another
on the same zone. The turn lists no tools from it and logs
`rally_mcp_list_failed`. Give that server a custom domain on another zone.

## Check that it works

```sh
curl https://<your host>/v1/responses \
  -H "Authorization: Bearer <one of RALLY_API_KEYS>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
    "addressing": {"agent_name": "Atlas"},
    "input": [{"role": "user", "author": "p_maya", "content": "Atlas, what is 17 times 23?"}]
  }'
```

A JSON response with `"status": "completed"` and a `usage.cost` means the
server, its key, OpenRouter and the database all work. From here,
[`docs/building-a-multi-person-chat.md`](../../docs/building-a-multi-person-chat.md)
builds an app on it.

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

## Changing behavior

`createRallyServer` takes functions, not classes. Replace `staticKeys` with
your own `authenticate` to check keys your way, pass `usage` to send each
model call's cost wherever you track it, pass `beforeToolCall` to rewrite or refuse
tool calls, or pass your own `store` (it must pass
`storeGuarantees` from `@rally/server/store-suite`). See
[`docs/rally-server.md`](../../docs/rally-server.md).

Sessions compact only when `RALLY_COMPACT_AT` is set, on either runtime: a
share of the model's context window in (0, 1], such as `0.8`. Past it, a turn
that answered has the transcript summarized before it is released. Unset,
sessions never compact, and a long one fails once it outgrows the model's
context. The template leaves it unset; the number is yours to choose.
