---
title: Delete a session
description: Delete the conversation, its people and every stored token.
mirrors: docs/rally-server.md
operation: deleteSession
sample: session-lifecycle#delete
---
You cannot undo this.

## Returns

A confirmation, or `404 session_not_found`.

```json title="Response"
{
  "id": "sess_01",
  "object": "session.deleted",
  "deleted": true
}
```
