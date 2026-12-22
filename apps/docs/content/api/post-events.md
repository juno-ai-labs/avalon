---
title: Post events
description: Say something, answer a function call, ask for an answer, or stop a turn.
mirrors: docs/rally-server.md
operation: postEvents
sample: session#message
---
If an event starts a turn, the turn runs inside this request. Send `Accept: text/event-stream` to [stream it](/docs/streaming#stream-a-session).

## Returns

Every event this request stored, in order, in `data`. A message for the people returns its own event and a `rally:no_reply`. See [Session events](/docs/api/session-events).

```json title="Response, first two events"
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
      "addressing": {
        "decision": "agent",
        "source": "model",
        "model": "typesafe/jev-1.14"
      },
      "created_at": 1797465820
    },
    {
      "id": "evt_02",
      "sequence": 2,
      "type": "session.turn.created",
      "turn_id": "turn_01",
      "on_behalf_of": "p_maya",
      "message_id": "msg_01",
      "created_at": 1797465820
    }
  ]
}
```
