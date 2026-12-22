---
title: Create a response
description: Send a conversation and get the agent's answer. Rally keeps nothing.
mirrors: docs/rally-server.md
operation: createResponse
sample: quickstart
---
Takes OpenAI's Responses request, plus `participants`, `addressing`, and an `author` on each message. Returns a response, or server-sent events when `stream` is `true`.

These parts of OpenAI's API are refused: `store: true`, `previous_response_id`, `context_management`, and every tool type but `function`. For MCP tools, use a [session](/docs/sessions).

## Returns

A Responses object with these additions.

| Field | Meaning |
| --- | --- |
| `addressing` | Who the newest message was for: `decision`, `source` and `model`. See [Addressing](/docs/addressing). |
| `output[]` | [Items](/docs/api/items). Rally's own are `rally:no_reply` and `rally:refused_call`. |
| `output[].on_behalf_of` | On a function call, the participant it acts for. |
| `usage.cost` | What the request cost, in US dollars. |
| `usage.participant` | The participant the answer acted for. |

```json title="Response"
{
  "id": "resp_01",
  "object": "response",
  "status": "completed",
  "model": "deepseek/deepseek-v4.1-flash-1214",
  "output": [
    {
      "type": "message",
      "id": "msg_01",
      "role": "assistant",
      "status": "completed",
      "content": [
        {
          "type": "output_text",
          "text": "17 times 23 is 391.",
          "annotations": []
        }
      ]
    }
  ],
  "addressing": {
    "decision": "agent",
    "source": "model",
    "model": "typesafe/jev-1.14"
  },
  "usage": {
    "input_tokens": 214,
    "output_tokens": 12,
    "total_tokens": 226,
    "cost": 0.000061,
    "participant": "p_maya"
  }
}
```
