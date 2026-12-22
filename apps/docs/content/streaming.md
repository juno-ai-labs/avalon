---
title: Streaming
description: Show the agent's words as the model writes them, from a response or from a session.
mirrors: docs/rally-server.md, docs/building-a-multi-person-chat.md
---
## Stream a response

Set `stream: true`. Rally sends the same events as OpenAI's Responses API and none of its own, so OpenAI's stream helpers work unchanged.

@sample streaming

`addressing` is on the response object from the first event, `response.created`. You know whether the agent will answer before any text arrives.

| Event | Carries |
| --- | --- |
| `response.created` | The response, with `addressing`. |
| `response.output_text.delta` | The next piece of text, in `delta`. |
| `response.function_call_arguments.done` | A function call's full arguments. |
| `response.output_item.done` | A finished [item](/docs/api/items). |
| `response.completed` | The whole response, with `usage`. |
| `response.failed` | The error, the items sent so far, and what they cost. |

## Stream a session

Send `Accept: text/event-stream` when you post events. The request runs the turn, and the stream closes when the work is done.

@sample session-streaming

Text arrives as `session.turn.output_text.delta`. The finished message follows as `session.item.done`. [Session events](/docs/api/session-events) lists the rest.

## Everyone else in the room

Only the request that runs a turn gets its stream. Other devices read the log after the last `sequence` they have.

@sample session-lifecycle#list

Asking once a second is fine for a few people. Beyond that, read the stream on your backend and push it to every device.

The person who sent a message sees an item twice: once in the stream and once in the log. Match on the item's `id` to show it once.

## If the connection drops

- **A response** is lost with its connection. Send the request again.
- **A session** keeps what it stored. The turn that was running stops after its current model call and is marked `session.turn.interrupted` at the next request. Read the log to see how far it got, then post `session.input.respond` to ask again.
