---
title: Node
description: Run the server on a machine of your own, without Docker.
mirrors: apps/self-host/README.md
---
You need Node 22.20 or newer and pnpm. The repository names the pnpm version, and `corepack enable` picks it up.

## Build and start

```bash title="Terminal"
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @rally/self-host build:node
```

Set the [configuration](/docs/self-hosting/configuration) in the environment, then start.

```bash title="Terminal"
export DATABASE_URL="postgres://..."
export RALLY_API_KEYS="rk_..."
export OPENROUTER_API_KEY="sk-or-..."
export RALLY_CREDENTIAL_KEY="..."

pnpm --filter @rally/self-host start
```

`start` applies database migrations, then serves on port 8787, or on `PORT` if you set it. Put a reverse proxy with TLS in front of it, and turn off response buffering there so streams arrive as they are written.

## Try it on your laptop

The repository can run its own Postgres. You need Postgres 16 or newer installed, and an OpenRouter key.

```bash title="Terminal"
pnpm db:start
cp .env.example .env.local   # then fill in the keys
DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres pnpm --filter @rally/server migrate
pnpm dev:node
```

This runs the source directly, at `http://localhost:8787`.

Next, [check that it works](/docs/self-hosting#check-that-it-works).
