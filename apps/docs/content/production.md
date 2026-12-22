---
title: Going to production
description: What to check before real people use it: identity, keys, retries, limits and long requests.
---
## Identity

- Keep the API key on your backend. It can speak as anyone and read every session in the account.
- Take `author` from your own sign-in. Rally believes what you send.
- Run every function call as `on_behalf_of`, and check that person's rights in your own system.
- Before you show a session's log to someone, check that they belong in that room. Rally knows your key, not your users.

## Keys

Use one key for each environment, so you can revoke one alone. Every key in an account reaches the same sessions and spends the same credit, so use a separate account to keep staging apart. The console shows a key once, and Rally stores only its hash. To rotate, make a new key, deploy it, then revoke the old one.

## Retries

| Request | Safe to repeat? |
| --- | --- |
| `POST /v1/responses` | Yes, though each attempt that reaches a model costs money. |
| `POST /v1/sessions` | No. A repeat makes a second session. |
| `POST .../events` | Yes, when each event has its own `id`. |
| `PUT` and `DELETE` | Yes. A repeated delete answers 404. |

Retry 408, 429 and 5xx answers after a wait. Do not retry other 4xx answers: the request itself is wrong. [SDK retries](/docs/sdks#retries-and-timeouts) follow these rules.

## Limits on the hosted API

| Limit | Value | What you get past it |
| --- | --- | --- |
| Requests running at once, per account | 20 | `429 too_many_requests_in_flight` |
| Time to post a function result | 60 seconds | `session.tool_result.rejected` |
| Time for one MCP request | 30 seconds | `mcp_server_unreachable` or `mcp_call_outcome_unknown` |
| Events in a page, unless you ask for another number | 500 | `has_more: true` |

Your own server has the last three. The first is the hosted API's.

## Long requests

A turn runs inside the request that started it, and can take a while when the agent uses tools. Stream it, or set a long client timeout: the request also runs the turns that queue behind yours. If a caller leaves, no new model call starts. The one in flight has 30 seconds to finish on the hosted API, and is paid for.

## In your app

- Give each session a [budget](/docs/credits-and-costs#give-a-session-a-budget).
- Show nothing for `rally:no_reply`, unless its [`reason`](/docs/addressing#why-the-agent-did-not-answer) is `budget_reached` or `insufficient_credits`. Say so for those two, or the agent looks broken.
- Show something helpful for `session.turn.failed`.
