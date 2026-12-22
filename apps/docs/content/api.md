---
title: API reference
label: Introduction
description: One HTTP API, JSON in and out, with streams as server-sent events.
mirrors: docs/rally-server.md
---
## Base URL

```text title="Hosted"
https://rallywith.ai
```

On your own server, use its address. Every path starts with `/v1`.

## Authentication

Send your key as a bearer token on every request.

```http title="Header"
Authorization: Bearer rk_live_...
```

Get a hosted key in the [console](/#/settings/keys). On your own server, keys are the ones you set in [`RALLY_API_KEYS`](/docs/self-hosting/configuration). A missing or wrong key answers `401 invalid_api_key`.

::: warning
A key can speak as any participant and read every session in the account. Keep it on your backend.
:::

## Endpoints

| | |
| --- | --- |
| `POST /v1/responses` | [Create a response](/docs/api/create-response) |
| `POST /v1/responses/compact` | [Compact a transcript](/docs/api/compact-response) |
| `POST /v1/sessions` | [Create a session](/docs/api/create-session) |
| `GET /v1/sessions/{session_id}` | [Retrieve a session](/docs/api/get-session) |
| `POST /v1/sessions/{session_id}` | [Update a session](/docs/api/update-session) |
| `DELETE /v1/sessions/{session_id}` | [Delete a session](/docs/api/delete-session) |
| `PUT /v1/sessions/{session_id}/participants/{participant_id}` | [Add or replace a participant](/docs/api/put-participant) |
| `DELETE /v1/sessions/{session_id}/participants/{participant_id}` | [Remove a participant](/docs/api/remove-participant) |
| `POST /v1/sessions/{session_id}/events` | [Post events](/docs/api/post-events) |
| `GET /v1/sessions/{session_id}/events` | [List events](/docs/api/list-events) |

## Fields Rally does not list

Rally checks the fields it defines and passes every other one to the model's provider unchanged. `temperature`, `reasoning`, `max_output_tokens` and `text` all work as they do in OpenAI's Responses API, if the model supports them.

## Models

`model` is any [OpenRouter model id](https://openrouter.ai/models), with the provider first, such as `deepseek/deepseek-v4.1-flash-1214`.

## Money and time

Costs and budgets are in US dollars. `created_at` is in seconds since 1970, and Rally's ids start with their kind: `resp_`, `sess_`, `turn_`, `evt_`.

## OpenAPI

[`/openapi.json`](/openapi.json) describes every endpoint. Use it to make a client in another language, or to give the API to an agent.
