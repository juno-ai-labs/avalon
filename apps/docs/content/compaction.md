---
title: Compaction
description: Shorten a long transcript to a summary and the messages nobody has answered yet.
mirrors: docs/rally-server.md
---
Each request with [Responses](/docs/api/create-response) carries the whole conversation, so a long one costs more each time and can outgrow the model's context. Compact it, then carry on from the result.

@sample compact

The output is one `compaction` item, followed by the messages and function calls that still wait for an answer.

```json title="Response"
{
  "id": "cmp_resp_01",
  "object": "response.compaction",
  "output": [
    { "type": "compaction", "id": "cmp_01", "encrypted_content": "rally1.eyJ..." },
    { "type": "message", "role": "user", "author": "p_theo", "content": "Atlas, what is left to do?" }
  ],
  "usage": { "input_tokens": 412, "output_tokens": 96, "total_tokens": 508, "cost": 0.00009 }
}
```

Replace your transcript with `output` and send it as the next request's `input`.

## What the summary keeps

- Each request and decision, under the name and id of the person who made it.
- Which exchanges were between people and not for the agent.
- Each tool call, who it acted for, and how it ended.
- Anything someone is still owed.

## Good to know

- One call to the `model` you name writes the summary, and you pay for that call.
- `encrypted_content` is not secret. It holds a summary of a transcript you already have.
- Rally reads only its own `compaction` items. One from another API is refused with `unreadable_compaction`.
- A session does not need this endpoint. See [Long sessions](/docs/sessions#long-sessions).
