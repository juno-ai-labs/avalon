---
title: Remove a participant
label: Remove
description: Let someone leave, and delete their tools and tokens.
mirrors: docs/rally-server.md
operation: removeParticipant
sample: session-lifecycle#remove-participant
---
Their messages stay in the log. A turn that acts for them is cancelled, and the next turn in the queue runs in this request.

## Returns

A confirmation, plus `events`: what this change caused.

```json title="Response"
{
  "id": "p_ines",
  "object": "session.participant.deleted",
  "deleted": true,
  "events": [
    {
      "id": "evt_08",
      "sequence": 8,
      "type": "session.participant.left",
      "turn_id": null,
      "participant": { "id": "p_ines" },
      "created_at": 1797465960
    }
  ]
}
```
