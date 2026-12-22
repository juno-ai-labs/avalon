---
title: Personal tools with MCP
description: Each person connects their own MCP servers. The agent uses a person's token only when it acts for that person.
mirrors: docs/rally-server.md
---
MCP servers give an agent tools over HTTP: calendars, issue trackers, databases. In a [session](/docs/sessions), Rally calls them for you.

Put a server on a **participant** and its token is used only for that person. Put it on the **agent** and everyone shares it.

::: warning
The token is private. The result is not. What a tool returns joins the conversation: anyone who can read the session sees it, and the agent can use it when it answers someone else.
:::

@sample personal-tools

When Maya asks, Rally calls the tool with her token. When Theo asks for the same tool, Rally refuses the call and the agent names Maya as the person who can make it.

```json title="An MCP call in the log"
{
  "type": "mcp_call",
  "server_label": "calendar",
  "name": "list_events",
  "arguments": "{\"day\":\"today\"}",
  "on_behalf_of": "p_maya",
  "credential": "participant",
  "output": "10:00 Design review",
  "error": null
}
```

## The same server for several people

Two people can each bring the same `server_label` with their own token. The `server_url` must be the same. The agent sees one set of tools, and Rally picks the token of the person it acts for. A person's own entry wins over a shared one.

## Limit the tools

Set `allowed_tools` to a list of names, and the agent sees only those.

## How Rally keeps tokens

- Rally encrypts `authorization` and `headers` before it stores them, and ties each to its session, person and server.
- No answer or event ever shows them.
- Put a token only in `authorization` or `headers`. Rally stores `server_url` as it is and shows it.
- To replace a token, [put the participant again](/docs/api/put-participant) with the new one. The next call uses it.

Rally does not run sign-in flows. Your app gets the token, for example with OAuth, and gives it to Rally.

## When a call fails

A call that Rally refuses is a `rally:refused_call` item with a `code`. A call that fails is an `mcp_call` item with the code in `error`.

| Code | What it means |
| --- | --- |
| `tool_belongs_to_another_participant` | Only the people it names may use the tool. |
| `tool_needs_a_participant` | The tool is personal, and no person started this turn. |
| `credential_rejected` | The server refused the token. A `session.credential.rejected` event tells you whose. |
| `mcp_server_unreachable` | The call never reached the server. |
| `mcp_call_outcome_unknown` | The call was sent and no answer came. It may have run, so Rally does not repeat it. |
| `tool_refused_by_policy` | `allowed_tools` does not allow it. A refusal by your own server's `beforeToolCall` has the code you gave it. |

The model reads these too, and tells the room what went wrong.

## Limits

- One request to an MCP server may take 30 seconds.
- On the hosted API, servers must be on public addresses. Your own server can [allow private ones](/docs/self-hosting/configuration#private-mcp-servers), but not safely when people bring their own servers.
- Rally never asks a person to approve a call. `require_approval` may be left out or `never`. To check calls yourself, use [`beforeToolCall`](/docs/self-hosting/customize#check-tool-calls) on your own server.
