---
title: Create a session
description: Start a conversation that Rally keeps.
mirrors: docs/rally-server.md
operation: createSession
sample: session#create
---
You can add people now, or later with [Add or replace a participant](/docs/api/put-participant).

## Returns

The session. Tools are listed by name and server, and never with their tokens.

| Field | Meaning |
| --- | --- |
| `status` | `idle`, `in_progress`, `requires_action` while a function result is awaited, or `budget_reached`. |
| `budget` | `limit` and `used` in US dollars, or `null`. |
| `usage` | `cost` in all, and each person's turns in `by_participant`. Addressing decisions are only in `cost`. |
| `last_sequence` | The newest event's sequence. |

```json title="Response"
{
  "id": "sess_01",
  "object": "session",
  "status": "idle",
  "agent": {
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "instructions": "You help a small team plan their week.",
    "addressing": { "agent_name": "Atlas" },
    "tools": []
  },
  "participants": [
    {
      "id": "p_maya",
      "object": "session.participant",
      "name": "Maya",
      "tools": [],
      "metadata": {}
    },
    {
      "id": "p_theo",
      "object": "session.participant",
      "name": "Theo",
      "tools": [],
      "metadata": {}
    }
  ],
  "budget": null,
  "usage": { "cost": 0, "by_participant": {} },
  "last_sequence": 0,
  "metadata": {},
  "created_at": 1797465819
}
```
