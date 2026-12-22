---
title: Retrieve a session
description: Read the agent, the people, the status and the cost so far.
mirrors: docs/rally-server.md
operation: getSession
sample: session-lifecycle#retrieve
---
The conversation itself is in the session's events: see [List events](/docs/api/list-events).

## Returns

The session, or `404 session_not_found`.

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
