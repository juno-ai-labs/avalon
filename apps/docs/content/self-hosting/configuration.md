---
title: Configuration
description: Every setting the server reads from its environment.
mirrors: apps/self-host/README.md, docs/rally-server.md
---
## Required

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Your Postgres connection string. Not needed on Workers with [Hyperdrive](/docs/self-hosting/cloudflare#connect-to-postgres). |
| `RALLY_API_KEYS` | The keys your backends may use, separated by commas. |
| `OPENROUTER_API_KEY` | Your OpenRouter key. |
| `RALLY_CREDENTIAL_KEY` | 32 random bytes in base64. Encrypts MCP tokens. |

```bash title="Example"
DATABASE_URL=postgres://rally:password@db.example.com:5432/rally
RALLY_API_KEYS=rk_one,rk_two
OPENROUTER_API_KEY=sk-or-...
RALLY_CREDENTIAL_KEY=...
```

Never commit these. Use your host's secret store.

All keys in `RALLY_API_KEYS` belong to one account, so each can read every session. To give each customer an account, write your own [`authenticate`](/docs/self-hosting/customize#check-keys-your-way).

## Optional

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | The port on Node and Docker. Railway and Render set it for you. |
| `RALLY_COMPACT_AT` | Unset | When to summarize a long session, as a share of the model's context window: above 0 and at most 1, such as `0.8`. |
| `RALLY_ALLOW_PRIVATE_MCP` | `false` | Set to `true` to allow every MCP server on a private address. Read [Private MCP servers](#private-mcp-servers) first. |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | Another address for OpenRouter's API. |

::: note
With `RALLY_COMPACT_AT` unset, sessions are never summarized, and a very long one fails once it outgrows the model's context. The number is yours to choose.
:::

When `RALLY_COMPACT_AT` is set, Rally checks the size after each answer. Past your share, it writes the summary after the turn has ended, so nobody waits. The summary is a model call you pay for.

## Private MCP servers

By default the server refuses MCP servers on private addresses. On Node it also refuses a public name that points to a private address. This stops anyone who can add a tool from reaching your internal network through Rally.

Turning the check off opens every private address, your database and cloud metadata included, to every MCP server anyone adds. Do it only when you choose all of them yourself, never when your users can bring their own. On a deployed Worker it has no effect, because Workers cannot reach private addresses.

## Rotate a key

- **API key:** add the new one to `RALLY_API_KEYS`, deploy, move your backends, then remove the old one.
- **Credential key:** changing it makes stored tokens unreadable. Put each participant and agent again with their tokens after the change.
