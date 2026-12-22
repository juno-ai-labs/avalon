---
title: Session events
description: Everything a session can tell you, and which events are kept in the log.
mirrors: docs/rally-server.md
---
Every event in the log has an `id`, a `sequence`, a `type` and `created_at`.

```json title="An event"
{
  "id": "evt_07",
  "sequence": 7,
  "type": "session.turn.completed",
  "turn_id": "turn_01",
  "usage": { "input_tokens": 1840, "output_tokens": 212, "cost": 0.004131, "participant": "p_maya" },
  "created_at": 1797465824
}
```

## Items

| `type` | Meaning |
| --- | --- |
| `session.item.done` | An [item](/docs/api/items) joined the conversation. `turn_id` is `null` for a person's message. |
| `session.item.added` | An item from the agent has started. Stream only. |
| `session.turn.output_text.delta` | The next piece of the agent's text, in `delta`. Stream only. |

## Turns

| `type` | Meaning |
| --- | --- |
| `session.turn.created` | A turn started, acting for `on_behalf_of`, to answer `message_id`. |
| `session.turn.queued` | A turn waits for the one in `behind`. |
| `session.turn.completed` | The turn finished. `usage` has its cost. |
| `session.turn.failed` | The turn stopped. `error` has a `code` and a `message`. |
| `session.turn.cancelled` | Someone stopped the turn, or its person left. |
| `session.turn.interrupted` | The request that ran the turn went away. It names calls whose outcome is unknown. |
| `session.message.requeued` | A message sent to steer a turn came too late, and gets a turn of its own. |

## Status

| `type` | Meaning |
| --- | --- |
| `session.in_progress` | A turn is running. |
| `session.idle` | Nothing is running. |
| `session.requires_action` | The turn waits for your function results. `call_ids` lists each call with its `expires_at`. |
| `session.budget_reached` | The session has spent its budget. |

## People and tools

| `type` | Meaning |
| --- | --- |
| `session.participant.joined`, `.updated`, `.left` | Someone joined, changed or left. |
| `session.credential.rejected` | An MCP server refused a token. `participant_id` says whose, or is `null` for a shared one. |
| `session.tool_result.rejected` | A function result was not used: `overtime`, or `not_waiting` for it. |

## Errors

`error` is sent when the request itself fails after it was accepted. Its `error` has a `code` and a `message`. It is not in the log, so it has no `id` or `sequence`.

New event types can appear. Ignore ones you do not know.
