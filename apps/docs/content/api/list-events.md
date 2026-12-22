---
title: List events
description: Read the session's log, in order, from any point.
mirrors: docs/rally-server.md
operation: listEvents
sample: session-lifecycle#list
---
Keep the last `sequence` you have and pass it as `after`. While `has_more` is `true`, ask again.

## Returns

Events in order. Pieces of text sent during a stream are not in the log: the finished message is.

```json title="Response"
{
  "object": "list",
  "data": [
    {
      "id": "evt_01",
      "sequence": 1,
      "type": "session.item.done",
      "turn_id": null,
      "item": {
        "type": "message",
        "id": "msg_01",
        "role": "user",
        "status": "completed",
        "author": "p_maya",
        "content": "Atlas, what should we do first?"
      },
      "created_at": 1797465819
    }
  ],
  "last_sequence": 6,
  "has_more": true
}
```
