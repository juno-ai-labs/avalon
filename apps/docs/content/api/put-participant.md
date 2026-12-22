---
title: Add or replace a participant
label: Add or replace
description: Let someone join, or change their name, instructions or tools.
mirrors: docs/rally-server.md
operation: putParticipant
sample: session-lifecycle#put-participant
---
This replaces the whole participant. To change one tool, send all of their tools, with their tokens. A new token is used from the next call, even in a turn that is running.

## Returns

The participant, plus `events`: what this change added to the log.

```json title="Response"
{
  "id": "p_ines",
  "object": "session.participant",
  "name": "Ines",
  "tools": [],
  "metadata": {},
  "events": [
    {
      "id": "evt_07",
      "sequence": 7,
      "type": "session.participant.joined",
      "turn_id": null,
      "participant": {
        "id": "p_ines",
        "name": "Ines",
        "instructions": null,
        "tools": [],
        "metadata": {}
      },
      "created_at": 1797465900
    }
  ]
}
```
