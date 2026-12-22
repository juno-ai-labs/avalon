---
title: Items
description: What a transcript is made of. OpenAI's Responses items, plus a few of Rally's.
mirrors: docs/rally-server.md
---
You send items in `input`, and get them in `output` or inside a session's `session.item.done` events. Every item from OpenAI's Responses API works.

## Message

```json title="From a person"
{ "type": "message", "role": "user", "author": "p_maya", "content": "Atlas, pull Q3 revenue." }
```

`author` is a participant's id. Leave it out for a message from your own system. The agent's messages have the role `assistant` and no author.

## Function call and its output

```json title="A call and its result"
[
  { "type": "function_call", "id": "fc_01", "call_id": "call_1", "name": "run_sql", "arguments": "{\"query\":\"select 1\"}", "status": "completed", "on_behalf_of": "p_maya" },
  { "type": "function_call_output", "call_id": "call_1", "output": "1" }
]
```

`on_behalf_of` is the participant the call acts for, or `null` when no person started the turn. Send it back unchanged.

## MCP call

Sessions only. Rally made the call and has the result.

| Field | Meaning |
| --- | --- |
| `server_label`, `name`, `arguments` | What was called. |
| `on_behalf_of` | The participant it acted for. |
| `credential` | `participant` or `shared`: whose token it used. |
| `output`, `error` | The result, or what went wrong. One of them is `null`. |

## No reply

```json title="rally:no_reply"
{ "type": "rally:no_reply", "id": "nr_01", "reason": "people" }
```

The agent stayed quiet. [Addressing](/docs/addressing#why-the-agent-did-not-answer) lists the reasons. In a session it also has the `message_id` it answers.

## Refused call

```json title="rally:refused_call"
{
  "type": "rally:refused_call",
  "id": "rc_01",
  "call_id": "call_1",
  "name": "run_sql",
  "arguments": "{\"query\":\"select 1\"}",
  "on_behalf_of": "p_theo",
  "code": "tool_belongs_to_another_participant"
}
```

The agent asked for a tool it may not use for this person. Rally has already told the model why, so there is nothing to run. Keep it in the transcript.

## Code call

`rally:code_call` is a [Code Mode](/docs/code-mode) program, with its `code`, `output`, `status` and `on_behalf_of`. The calls it made are items of their own that carry its id as `parent_id`.

## Compaction

`compaction` stands for the older part of a transcript. [Compact a transcript](/docs/api/compact-response) makes it, and `input` accepts it.
