---
title: Tools
description: The three kinds of tool, and where each one is accepted.
mirrors: docs/rally-server.md, docs/code-mode.md
---
A tool on the agent is shared. A tool on a participant is used only for that person.

| `type` | Responses | Sessions | Runs in |
| --- | --- | --- | --- |
| `function` | Yes | Yes | Your app |
| `mcp` | No | Yes | Rally, with the person's token |
| `rally:code` | No | On the agent only | Rally, on Cloudflare Workers |

## Function

```json title="A function tool"
{
  "type": "function",
  "name": "run_sql",
  "description": "Runs a read-only query as the person who asked.",
  "parameters": {
    "type": "object",
    "properties": { "query": { "type": "string" } },
    "required": ["query"]
  }
}
```

| Field | | Meaning |
| --- | --- | --- |
| `name` | Required | What the model calls. |
| `description` | | When and how to use it. The model reads this. |
| `parameters` | | The arguments, as a JSON Schema object. |
| `strict` | | Passed to the model's provider. |

If several people carry a function with the same name, its definition must be the same for all. See [Function calls](/docs/function-calls).

## MCP server

```json title="An MCP server"
{
  "type": "mcp",
  "server_label": "linear",
  "server_url": "https://mcp.linear.app/mcp",
  "authorization": "<access token>",
  "headers": { "X-Tenant": "acme" },
  "allowed_tools": ["list_issues", "create_issue"]
}
```

| Field | | Meaning |
| --- | --- | --- |
| `server_label` | Required | Your short name for the server: letters, digits, `_` and `-`. |
| `server_url` | Required | The server's address. The same for everyone who uses the label. |
| `authorization` | | The access token. Stored encrypted and never returned. |
| `headers` | | More headers to send. Never returned. |
| `allowed_tools` | | The tool names the agent may use, as a list or `{"tool_names": [...]}`. Left out, all of them. |
| `require_approval` | | Leave out, or `never`. Rally does not ask people to approve calls. |

See [Personal tools with MCP](/docs/personal-tools).

## Code Mode

```json title="Code Mode"
{ "type": "rally:code" }
```

It has no other fields. See [Code Mode](/docs/code-mode).
