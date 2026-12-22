---
title: Upgrades and operations
label: Upgrade and operate
description: Take new versions, watch the server, and know what each log line means.
mirrors: apps/self-host/README.md, docs/rally-server.md, docs/session-store.md
---
## Upgrade

```bash title="Terminal"
git pull https://github.com/juno-ai-labs/avalon main
```

Then deploy the way you did the first time.

- **Docker and Node** apply new migrations when they start.
- **Workers** need the [migrate command](/docs/self-hosting/cloudflare#create-the-tables) before `pnpm run deploy`.

Let the old server finish its turns and stop before the new one starts. There are no tagged releases yet, so read what changed before you pull, above all if you pass your own options or store.

## Watch it

`GET /health` answers `ok` when the server is up. It does not check the database.

The server logs one JSON object per line, with an `event` name. No log line holds a message, a token or a provider's own words.

| `event` | Meaning | What to do |
| --- | --- | --- |
| `rally_usage` | One model call and its cost. | Nothing. Goes away when you pass your own `usage`. |
| `rally_upstream_error` | OpenRouter refused or failed a call. | Check `status`: 401 or 402 means your OpenRouter key or balance. |
| `rally_mcp_list_failed` | An MCP server did not list its tools, so the turn ran without them. | Check that the server is up and the token is valid. |
| `rally_mcp_timeout` | An MCP request took more than 30 seconds. | Look at that server. |
| `rally_addressing_fallback` | The decision model failed, so the agent answered. | Nothing, unless it repeats. |
| `rally_turn_failed` | A turn ended with an error. | Read its `code`. |
| `rally_cost_missing` | OpenRouter reported no cost for a call. | Nothing, unless you track costs or set session budgets. That call's cost is unknown, and a budget does not count it. |
| `rally_compaction_skipped`, `rally_compaction_failed` | A long session was not summarized. | Read the `reason` or `code`. |
| `rally_unhandled_error` | A fault in the server. | Please [report it](https://github.com/juno-ai-labs/avalon/issues). |

## Back up

Everything Rally keeps is in Postgres. Back that up, and keep a copy of `RALLY_CREDENTIAL_KEY` somewhere else. Without the key, the MCP tokens in a backup cannot be read.

## Scale

The server keeps no state between requests, so you can run as many copies as you like against one database. Any copy can serve any request.

## Connections and TLS

Rally sets no TLS version of its own, so each runtime's defaults apply. Those defaults offer a key exchange that protects today's traffic from future quantum computers:

- **Node** offers it from 22.20.
- **Workers** offer it to callers and to servers that support it. Hyperdrive's link to your database does not have it yet.
- **Postgres** uses it only if your server allows it. On Postgres 18 with OpenSSL 3.5 or newer, set `ssl_groups = 'X25519MLKEM768:X25519:prime256v1'`.
