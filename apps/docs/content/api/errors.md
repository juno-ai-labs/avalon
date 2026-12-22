---
title: Errors
description: Every error has a code to branch on, and names the field it rejects.
mirrors: docs/rally-server.md
---
@sample errors

```json title="400 Bad Request"
{
  "error": {
    "type": "invalid_request_error",
    "code": "invalid_field",
    "param": "model",
    "message": "model:too_small"
  }
}
```

Branch on `code`. `param` is the path of the field at fault, such as `model`, or `null`. An index in the path is written `participants.1.id` or `input[2].author`, by the check that failed. `message` is for people, and never repeats the value you sent.

## The request is wrong

Fix the request before you send it again.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `invalid_json` | The body is not JSON. |
| 400 | `invalid_field` | A field is missing or has the wrong shape. |
| 400 | `unsupported_field` | Rally does not support this field. |
| 400 | `unknown_participant` | An `author` is not one of the participants. |
| 400 | `unknown_message` | `message_id` names no message in the session. |
| 400 | `stateless_only` | `store` or `previous_response_id` was sent to Responses. Use a [session](/docs/sessions). |
| 400 | `unsupported_tool_type` | This endpoint does not take this kind of tool. |
| 400 | `tool_definition_conflict` | Two people carry one tool name with different definitions. |
| 400 | `approval_not_supported` | `require_approval` is something other than `never`. |
| 400 | `mcp_server_not_public` | The MCP server is on a private address. |
| 400 | `code_mode_unavailable` | This server cannot run Code Mode. |
| 400 | `unreadable_compaction` | Rally did not make this `compaction` item. |
| 400 | `upstream_rejected` | The model's provider refused the request, often for a model id that does not exist or a transcript that is too long. |
| 401 | `invalid_api_key` | The key is missing, wrong or revoked. |
| 402 | `insufficient_credits` | The account has no credit. |
| 404 | `not_found` | No such route. |
| 404 | `session_not_found` | No such session in this account. |
| 404 | `participant_not_found` | No such participant in the session. |
| 405 | `method_not_allowed` | The session route exists, but not with this method. |

## Try again later

| Status | `code` | Meaning |
| --- | --- | --- |
| 429 | `rate_limited` | The model's provider is limiting requests. |
| 429 | `too_many_requests_in_flight` | The account already has 20 requests running. Hosted API only. |
| 500 | `internal_error` | A fault in Rally. |
| 502 | `upstream_error` | The model's provider failed. |

## The server is not set up

These appear only on a [server you run](/docs/self-hosting).

| Status | `code` | Meaning |
| --- | --- | --- |
| 404 | `sessions_not_configured` | The server has no store. |
| 500 | `database_not_configured` | Neither `DATABASE_URL` nor Hyperdrive is set. |
| 500 | `credential_key_missing` | A session was given an MCP token, and `RALLY_CREDENTIAL_KEY` is not set. |
| 500 | `credential_key_invalid` | `RALLY_CREDENTIAL_KEY` is not 32 bytes in base64. |
| 500 | `credential_unreadable` | A stored token was encrypted with another key. |

## Errors in a stream

A stream has already answered 200 when something fails later. A response then ends with `response.failed`, which holds the error. A session sends `session.turn.failed` with the error's `code` and `message` in `error`. The SDKs raise their usual error for `response.failed`.

## When a tool call is refused

That is not an HTTP error. It is an item in the output that the model reads too. See the codes in [Personal tools](/docs/personal-tools#when-a-call-fails).
