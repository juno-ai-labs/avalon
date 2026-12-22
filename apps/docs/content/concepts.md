---
title: Core concepts
description: Five ideas explain the whole API: participants, authors, addressing, the acting person, and who keeps the conversation.
mirrors: docs/rally-server.md, docs/building-a-multi-person-chat.md
---
<figure>
<div class="talk">
<div><b>Maya</b><p>Theo, did the launch email go out?<small>For the people. The agent stays quiet.</small></p></div>
<div class="ben"><b>Theo</b><p>Not yet. Atlas, am I free at noon to finish it?<small>For the agent, which now acts for Theo.</small></p></div>
<div class="atlas"><b>Atlas</b><p>You are free from 12:00 to 13:30.<small>Read from Theo's calendar, not Maya's.</small></p></div>
</div>
<figcaption>One room, two people and one agent. The agent answers only the message that is for it, with the tools of the person who asked.</figcaption>
</figure>

## Participants

A **participant** is a person in the conversation. You choose the `id`, and `name` is what the agent and the others call them. A participant can also carry their own instructions and tools.

```json title="A participant"
{ "id": "p_maya", "name": "Maya", "instructions": "Keep answers short." }
```

There is one agent per conversation. Its name is `addressing.agent_name`.

## Authors

Each person's message carries `author`, the id of the participant who wrote it. Rally shows the model who said what, and escapes its own markers in everything people type and tools return, so nobody can write text that reads as another person's message.

::: warning
Rally trusts your key: whoever you name as `author` wrote the message. Take the author from your own sign-in, never from what a client sends.
:::

## Addressing

When a person speaks, Rally decides if the message is for the agent. If it is for the people, the agent does not answer. [Addressing](/docs/addressing) covers the modes and the cost.

## The acting person

An answer acts for one person: the author of the message it answers. That is the **acting participant**, and it decides three things:

- which personal tools the agent may use
- which token Rally sends to an MCP server
- who `on_behalf_of` names on a function call, so you can run it as them

A call to someone else's tool is refused by name. The agent tells the room who can make it, so that person can ask.

## Responses or sessions

**Responses** keep nothing. You hold the transcript and send it each time, as with OpenAI's Responses API. **Sessions** keep the conversation in Rally as one ordered log of events that every device can read.

| Choose | When |
| --- | --- |
| [Responses](/docs/api/create-response) | You already store messages, or you call from one backend job. |
| [Sessions](/docs/sessions) | People are on different devices, or they bring MCP servers with their own tokens. |

## Items and events

An **item** is one entry in a transcript: a message, a function call, its output. An **event** is something that happened in a session: an item was added, a turn started. Events carry a `sequence`, so every reader sees the same order. See [Items](/docs/api/items) and [Session events](/docs/api/session-events).

A **turn** is the agent's work on one message, from the first model call to the last word. A session runs one turn at a time and queues the rest.
