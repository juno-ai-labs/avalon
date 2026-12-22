---
title: Update a session
description: Change the agent, the budget or the metadata. Fields you leave out stay as they are.
mirrors: docs/rally-server.md
operation: updateSession
sample: session-lifecycle#update
---
A field you send replaces the old value whole. To change one of the agent's tools, send the full agent, with its tokens.

## Returns

The session, plus `events`: what this update caused. A higher budget can start a turn that was waiting, and that turn runs in this request.

```json title="Response"
{
  "id": "sess_01",
  "object": "session",
  "status": "idle",
  "agent": {
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "tools": []
  },
  "participants": [
    {
      "id": "p_maya",
      "object": "session.participant",
      "name": "Maya",
      "tools": [],
      "metadata": {}
    }
  ],
  "budget": { "limit": 5, "used": 0.42 },
  "usage": {
    "cost": 0.42,
    "by_participant": { "p_maya": 0.42 }
  },
  "last_sequence": 57,
  "metadata": { "team": "growth" },
  "created_at": 1797465819,
  "events": []
}
```
