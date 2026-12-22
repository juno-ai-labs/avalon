---
title: Compact a transcript
description: Replace the older part of a transcript with a summary.
mirrors: docs/rally-server.md
operation: compactResponse
sample: compact
---
See [Compaction](/docs/compaction) for when to use it and what the summary keeps.

## Returns

`output` is one `compaction` item, then the messages that nobody has answered yet. Send it as the next request's `input`.

```json title="Response"
{
  "id": "cmp_resp_01",
  "object": "response.compaction",
  "created_at": 1797465819,
  "output": [
    {
      "type": "compaction",
      "id": "cmp_01",
      "encrypted_content": "rally1.eyJ..."
    },
    {
      "role": "user",
      "author": "p_theo",
      "content": "Atlas, what is left to do?"
    }
  ],
  "usage": {
    "input_tokens": 412,
    "output_tokens": 96,
    "total_tokens": 508,
    "cost": 0.00009
  }
}
```
