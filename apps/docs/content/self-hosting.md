---
title: Self-hosting
label: Overview
description: Run the whole Rally server on your own infrastructure, with your own Postgres and your own OpenRouter key.
mirrors: apps/self-host/README.md, README.md
---
The open source server is the product, and the hosted API runs the same one. Self-hosting is free under AGPL-3.0, or under a [commercial licence](https://github.com/juno-ai-labs/avalon/blob/main/LICENSES/LicenseRef-Rally-Commercial.txt).

## Choose where to run it

::: cards
- [Docker](/docs/self-hosting/docker) One container on any host. Steps for Railway and Render included.
- [Node](/docs/self-hosting/node) A machine of your own, without Docker.
- [Cloudflare Workers](/docs/self-hosting/cloudflare) No servers to run, and the only one with Code Mode.
:::

| | Docker | Node | Workers |
| --- | --- | --- | --- |
| Responses, sessions, MCP tools | Yes | Yes | Yes |
| [Code Mode](/docs/code-mode) | No | No | Yes |
| Applies database migrations itself | Yes, at start | Yes, at start | No, you run one command |
| Model calls after the caller leaves | Run to the end | Run to the end | Cut off after 30 seconds |

## What you need

- **Postgres 14 or newer**, from any provider. Put it in the same region as the server: a turn makes several trips to it.
- **An [OpenRouter](https://openrouter.ai) key.** Every model call goes through it, and you pay OpenRouter directly.
- **API keys you make up**, which your backend sends to Rally.
- **A credential key**, which encrypts the MCP tokens people bring.

Make the last two now:

```bash title="Terminal"
# RALLY_API_KEYS: one API key
node -e "console.log('rk_' + require('crypto').randomBytes(24).toString('hex'))"

# RALLY_CREDENTIAL_KEY: 32 random bytes, in base64
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

::: warning
Keep a safe copy of the credential key. Tokens stored under one key cannot be read with another.
:::

## Get the code

```bash title="Terminal"
git clone https://github.com/juno-ai-labs/avalon
cd avalon
```

The template is in [`apps/self-host`](https://github.com/juno-ai-labs/avalon/tree/main/apps/self-host): one entry file for Node, one for Workers, and the Workers settings.

## Check that it works

Once your server is up, point the same variables at it and send a message.

```bash title="Terminal"
export RALLY_BASE_URL="https://rally.example.com"
export RALLY_API_KEY="rk_..."   # one of RALLY_API_KEYS
curl "$RALLY_BASE_URL/health"
```

@sample quickstart

An answer with `"status": "completed"` and a `usage.cost` means the server, its key and OpenRouter work. To check the database as well, [create a session](/docs/api/create-session).

Every guide and [SDK](/docs/sdks) on this site works with your server. Only the address changes.
