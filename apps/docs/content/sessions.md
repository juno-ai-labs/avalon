---
title: Sessions
description: Rally keeps the conversation as one ordered log. Your app keeps the session's id.
mirrors: docs/rally-server.md, docs/building-a-multi-person-chat.md
---
A session holds the agent, the people, and everything that happened between them.

## Create a session

@sample session#create

The answer's `id` names the session from here on. The `curl` samples read it from `SESSION_ID`.

Add and remove people at any time with [Add or replace a participant](/docs/api/put-participant) and [Remove a participant](/docs/api/remove-participant).

## Post a message

The turn runs inside this request. The answer holds every event it caused.

@sample session#message

```json title="The events, shortened"
{
  "object": "list",
  "data": [
    { "sequence": 1, "type": "session.item.done", "item": { "type": "message", "role": "user", "author": "p_maya" } },
    { "sequence": 2, "type": "session.turn.created", "turn_id": "turn_01", "on_behalf_of": "p_maya" },
    { "sequence": 3, "type": "session.in_progress" },
    { "sequence": 4, "type": "session.item.done", "item": { "type": "message", "role": "assistant" } },
    { "sequence": 5, "type": "session.turn.completed", "turn_id": "turn_01", "usage": { "cost": 0.00012 } },
    { "sequence": 6, "type": "session.idle" }
  ]
}
```

To show the words as they arrive, [stream the request](/docs/streaming#stream-a-session).

## Read the log

Every stored event has a `sequence`. Ask for events after the last one you have, and each device sees the same history in the same order.

@sample session-lifecycle#list

## When people talk at once

A session runs one turn at a time.

| Someone writes while a turn runs | What happens |
| --- | --- |
| A message for the people | Rally stores it. The turn goes on. |
| A message for the agent | It queues, and runs when the turn ends. The request that holds the session streams it. |
| A message with `delivery: "steer"` from the person the turn acts for | It joins the running turn at its next step. |

`session.turn.queued` tells the poster that their turn will run in someone else's request. Read its events from the log. If that request is lost, the queued turn waits until someone posts again: see [If the connection drops](/docs/streaming#if-the-connection-drops).

To stop a turn, post `session.input.cancel`.

::: note
Because a queued turn can run inside another person's request, a function call you receive may act for someone other than the poster. Always read [`on_behalf_of`](/docs/function-calls#run-it-as-the-right-person).
:::

## Post safely more than once

Give each event an `id` of your own. Rally stores an id once, so you can repeat a request that failed on the way. The answer to a repeat leaves out events already stored and can be empty, so read the log to see what happened.

## Start from an existing conversation

Pass `items` when you create the session to seed its log with [items](/docs/api/items) from somewhere else.

## Long sessions

A long session can outgrow the model's context. Your own server can summarize the older part for you when you set [`RALLY_COMPACT_AT`](/docs/self-hosting/configuration#optional). It does this after a turn ends, so no one waits for it, and the event log keeps every message. Unset, sessions are never summarized.
