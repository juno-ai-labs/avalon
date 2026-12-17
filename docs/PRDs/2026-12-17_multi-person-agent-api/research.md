# Research: agent APIs and what Rally can reuse

> Research session of 2026-12-17 for the multi-person agent API PRD. Supporting
> provenance, not a proposal. Every provider claim was read from live
> documentation on that date; anything that could not be confirmed is marked
> UNCONFIRMED. Provider APIs move quickly, so re-read the linked page before
> building against a detail here.

The question this research serves: Rally is becoming an API for conversations
with two or more humans and one agent, where each human brings their own tools
and credentials next to shared ones. Which existing agent API should it sit
closest to, what would a developer have to change to move to it, and what in
this repository already implements the hard part?

## What the four providers agree on

Read this section first; the provider sections below are its evidence.

### Two shapes, not four

| | Stateless inference | Managed sessions |
| --- | --- | --- |
| Shape | One request carries the whole conversation as items and returns items. | A stored agent, a long-lived session, events in, events out. |
| Who has it | OpenRouter (only this), OpenAI Responses, xAI Responses, Anthropic Messages | OpenAI Agents API (beta, 2026-09), Anthropic Managed Agents (beta, 2026-04) |
| Who runs the loop | The caller, or the server for hosted tools within one request | The provider |
| Who holds the transcript | The caller (OpenAI and xAI optionally store it for 30 days) | The provider |
| Open standard | **Open Responses** (Linux Foundation), implemented by all four vendors' ecosystems except Anthropic's own API | None. OpenAI's and Anthropic's session APIs resemble each other but share no specification. |

OpenRouter, the provider weighted most, sits entirely in the left column and
rejects server state with a 400. The two session APIs in the right column are
nearly the same design: versioned agent, session with a pinned copy, a
`{"events":[...]}` POST, an SSE stream without replay, `requires_action`,
vaults matched by MCP server URL, a per-session spend limit, thin webhooks.

### Every one of them assumes one human

| | Author on a user message | Humans per conversation | Whose credential a tool call uses |
| --- | --- | --- | --- |
| OpenRouter | None on Responses. `name` on Chat Completions only. | One `user` string per request | The caller's, per request. Nothing per person. |
| OpenAI Responses | None. `name` was dropped from Responses items. | One `safety_identifier` per request | One `authorization` per `mcp` entry, per request |
| OpenAI Agents API | None | "One session per chat or thread" | A vault matched by server URL |
| Anthropic Managed Agents | None | "Manage your users at the session granularity" | First vault with a matching URL, fixed at creation |
| xAI Responses | `name` as an end-user id | One `safety_identifier` per request | One `authorization` per `mcp` entry |

No inference or session API from these four has a participant, a per-message
author the server understands, or a rule for which person's credential a call
uses. The one place the rule exists is xAI's Agent SDK (`credentials:
"individual" | "shared"`, calls run "as the signed-in person whose message
started the turn"), which is a framework for agents deployed into chat tools
and does not model the conversation.

Rally's tree already enforces that rule, and more: per-turn execution
principal, personal versus shared connections, delegation, live re-checks, and
refusal by name.

### Where a participant fits in each shape

**In the stateless shape** the Open Responses extension rules give four
compliant places:

1. an optional extra field on a message item, for example
   `{"type":"message","role":"user","author":{"id":"..."},"content":[...]}`;
2. slug-prefixed item types and events (`rally:participant_joined`);
3. slug-prefixed hosted tools (`rally:connection`), each with a matching item
   type;
4. an extra top-level request field (`participants: [...]`), sent through the
   OpenAI SDK's `extra_body`.

A client that knows nothing of these still works, which is the definition of
"a proper superset". The cost of this shape is that the caller holds the
transcript and resends it, so the server cannot be the source of truth for who
said what; it has to trust or verify the authors the caller asserts.

**In the session shape** the server holds the transcript and the participants,
so authorship, joins, leaves and per-person credentials are server facts. A
participant becomes a field on the session and an `author` on the message
event, and each tool-use event can report whom it acted for. This is what
Rally's conversation object already is. The cost is that there is no standard
to be compatible with, only two vendor betas to resemble.

### What developers now expect, whichever shape

- Responses item and SSE event names for anything streamed.
- Function tools that hand control back to the caller, with `call_id`.
- Remote MCP declared as `{type:"mcp", server_label, server_url,
  authorization, allowed_tools, require_approval}`, with the caller doing the
  OAuth. First-party connector catalogues are leaving the APIs: OpenAI
  deprecated `connector_id`.
- A per-request end-user id (`safety_identifier`).
- Exact cost on every response (`usage.cost` at OpenRouter,
  `cost_in_usd_ticks` at xAI, `list_cost` at Anthropic).
- Vendor extensions carried as extra body fields and prefixed types.
- For sessions: vaults, a spend limit, thin signed webhooks.

### Tool approval

Three of the four expose a per-call approval pause (`require_approval` and
`mcp_approval_request` at OpenAI and OpenRouter, `always_ask` and
`user.tool_confirmation` at Anthropic). Rally's product policy forbids asking a
person to confirm a tool call. As an API for other people's products that
policy needs a fresh decision: a developer porting from OpenAI will send
`require_approval`, and the API must either honor it, ignore it, or reject it.

### How the others make money

| | Model |
| --- | --- |
| OpenRouter | No token markup. A 5.5% to 8% fee on credit purchases; 5% on bring-your-own-key above $25,000 a month. |
| OpenAI, xAI | List price per token plus per-call prices for hosted tools. |
| Anthropic Managed Agents | Tokens at list price plus $0.08 per session-hour. |

A markup on tokens through Rally would be a different model from OpenRouter's.
The per-call cost Rally already records in micro-USD is enough to implement
either a token markup, a credit-purchase fee, or a runtime fee.

### Self-hosting precedent

Anthropic ships `cma-server`: the same API as the hosted product, PostgreSQL
for storage, a pluggable secret manager, inference sent to any of several
backends, one tenant per deployment, proprietary licence. OpenAI's Agents SDK
defines a four-method session protocol with a dozen storage backends, and
documents a Cloudflare Worker as an environment provider. OpenRouter's SDK
asks the developer to implement `StateAccessor { load(); save() }`. Nobody
ships an open source server for the session shape.

## OpenRouter

Base URL `https://openrouter.ai/api/v1`, one version, no date pinning. Nothing
here was tested against the live API; it is from the documentation, the OpenAPI
specification and the changelog (latest entry 2026-12-03).

### Which surface is the agent API

OpenRouter has **no hosted agent, thread or session resource**. Its "agent API"
is two things together:

1. the **stateless Responses API** (`POST /responses`, GA since 2026-07-25,
   which the specification calls the "OpenResponses API format"), and
2. the **Agent SDK** (`@openrouter/agent`, `openrouter-agent-sdk`, `go-agent`,
   Apache-2.0), whose `callModel` loop runs in the developer's own process.

The compatibility page says of Assistants and Threads: "Not supported. Use the
Responses API or OpenRouter Agent SDK."

| Surface | Path | Status |
| --- | --- | --- |
| Responses | `POST /responses` | GA, listed first everywhere. |
| Chat Completions | `POST /chat/completions` | GA. |
| Anthropic Messages | `POST /messages` | GA. Anthropic SDKs and Claude Code point at `https://openrouter.ai/api`. |
| Batch | `POST /batches` | Live since 2026-09-25. |
| Server tools | `tools: [{type: "openrouter:*"}]` | Beta. |

The only loop OpenRouter runs itself is the server-tool loop inside one
request.

### State

- **Inference is stateless.** "Requests that set `store: true` or a non-null
  `previous_response_id` are rejected with a `400` error." There is no
  `GET /responses/{id}` and no conversation object. Multi-turn means resending
  the whole `input` array, reasoning and compaction items included.
- `session_id` (body, or `x-session-id` header) is a grouping key, not state:
  sticky routing for cache hits, observability grouping, and the default
  sandbox container id.
- Stored server-side: presets (versioned), files, sandbox containers, batches,
  and prompts only with opt-in logging.
- Agent SDK state is the developer's: implement `StateAccessor { load();
  save(state) }`. `ConversationState.status` is one of `in_progress`,
  `awaiting_approval`, `awaiting_hitl`, `awaiting_client_tools`,
  `awaiting_async_tools`, `complete`, `interrupted`.

### Wire format

```json
{"model":"openai/gpt-4o-mini",
 "input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Weather in SF?"}]},
          {"type":"function_call","call_id":"call-abc123","name":"get_weather","arguments":"{\"location\":\"San Francisco\"}"},
          {"type":"function_call_output","call_id":"call-abc123","output":"{\"temperature\":72}"}],
 "tools":[{"type":"function","name":"get_weather","description":"...","parameters":{"type":"object","properties":{"location":{"type":"string"}},"required":["location"]}}],
 "tool_choice":"auto"}
```

Output item types include `message`, `reasoning`, `function_call`,
`mcp_list_tools`, `mcp_call`, `mcp_approval_request`, `compaction`, and one per
server tool (`openrouter:web_search`, `openrouter:shell`,
`openrouter:subagent`). The SSE events are the OpenAI Responses names, plus
OpenRouter-only `response.fusion_call.*` and `response.debug`.

### Tools

- **Client function tools** in the standard shape, optionally `defer_loading`
  or `async`.
- **Server tools** are namespaced: `{"type":"openrouter:web_search",
  "parameters":{...}}`. The list includes `web_search`, `web_fetch`,
  `datetime`, `image_generation`, `files`, `tool_search`, `shell`,
  `apply_patch`, `subagent`, `advisor`.
- **Server loop controls**: `max_tool_calls` (30 at most) and
  `stop_server_tools_when`, an OR-list of `step_count_is`, `has_tool_call`,
  `max_tokens_used`, `max_cost`, `finish_reason_is`.
- **MCP, documented**: client-side only, through `@openrouter/mcp`
  (`createMCPTools({url, auth})`).
- **MCP, server-side**: in the specification since 2026-11-05 with no guide
  page (UNCONFIRMED): the OpenAI-shaped `{"type":"mcp", server_label,
  server_url, authorization, headers, allowed_tools, require_approval}` and the
  `mcp_approval_request` / `mcp_approval_response` items. A `connection_id`
  for a workspace-stored MCP credential is marked "not yet available".
- **Human in the loop is SDK-only**: `requireApproval` per tool or call,
  resumed with `approveToolCalls` / `rejectToolCalls`; manual tools
  (`execute: false`); deferred async tools.

### End-user identity

- `user` (one string per request) for attribution and abuse isolation;
  `safety_identifier` on Responses for upstream abuse identity.
- `/external-users` (since 2026-10-21) registers a tracking id: "No login
  account, policy, or credentials are created."
- `name` exists on Chat Completions messages; for non-OpenAI models it is
  prepended as `{name}: {content}`. Responses input messages have no `name`.
- **No concept of several humans in one conversation**, and no per-end-user
  tool credentials. The Vault and the unreleased `connection_id` are scoped to
  a workspace or an agent, never to a person in the chat.

### Tenancy and money

- Organization, then workspaces, then keys. Keys carry a spend `limit`, a
  reset period and an expiry. Guardrails set budgets and model allowlists.
- OAuth PKCE lets an end user bring their own OpenRouter account and returns a
  key for it.
- **OpenRouter does not mark up tokens.** Inference is at the provider's list
  price. The margin is a fee on credit purchases (5.5% Standard, 8% Business)
  and 5% on bring-your-own-key usage above $25,000 a month.
- Every response reports `usage.cost`, `is_byok`, and
  `cost_details.upstream_inference_cost`. `GET /generation?id=` returns the
  same after the fact.

### What a compatible API is expected to accept

`models: [...]` fallbacks; the `provider` preference object (`order`, `only`,
`ignore`, `sort`, `zdr`, `max_price`, and others); presets
(`model: "@preset/slug"`); variants (`:nitro`, `:floor`, `:free`);
`reasoning: {effort}`; `text.format` for structured output; `cache_control`
and `prompt_cache_key`.

### Decision models

OpenRouter serves decision models through `POST /api/v1/decisions`: a request
is `{model, state, questions}` where each question is a `choice`, `noul`,
`score` or `box`, and each answer comes back typed with a probability. The
models are listed by `GET /api/v1/models?output_modalities=decisions`; the
examples use `typesafe/jev-1.13`. A `/systemone` route is "compatible with the
TypeSafe SDKs".

Rally's addressing classifier asks the same kind of question today, but calls
TypeSafe directly (`JEV_SYSTEM_ONE_URL = "https://api.typesafe.ai/v1/systemone"`
in `packages/agent-harness/src/jev/client.ts`) with its own credential. Moving
it to OpenRouter's route leaves one upstream and one key for both the
conversation model and the decision model.

### Async

There is no background mode in practice, no resumable stream, and no inference
webhook. Aborting the connection cancels the request. Long-running agents are
an SDK pattern built on the persisted `StateAccessor`.

### Extension points

- `metadata`: 16 string pairs.
- `trace`: an open object; unknown keys pass through to observability.
- OpenRouter extends the OpenAI format with extra top-level body fields
  (`provider`, `models`, `plugins`, `session_id`, `trace`), with
  `openrouter:`-prefixed tool and item types, and with extra response fields.
  Clients are told to ignore unknown fields and enum values. Extensions are
  passed through the OpenAI SDK with `extra_body`.

### Direction of travel

OpenRouter is building toward hosted agents with connectors: Ori Intern
("Slack agents") has a Vault and Connections for GitHub, Slack, Google and MCP
servers. A public `/interns/*` API was removed from the specification on
2026-10-23. The API has 114 dated changelog entries since 2026-07-03.

### Sources

- <https://openrouter.ai/docs/api_reference/overview>
- <https://openrouter.ai/docs/api_reference/responses/overview>
- <https://openrouter.ai/docs/api_reference/responses/tool-calling>
- <https://openrouter.ai/docs/agent-sdk/overview>
- <https://openrouter.ai/docs/agent-sdk/call-model/tool-approval-state>
- <https://openrouter.ai/docs/guides/features/server-tools>
- <https://openrouter.ai/docs/guides/features/compatibility>
- <https://openrouter.ai/docs/cookbook/administration/user-tracking>
- <https://openrouter.ai/docs/guides/overview/auth/oauth>
- <https://openrouter.ai/pricing>
- <https://openrouter.ai/docs/openapi/openapi.yaml>
- <https://openrouter.ai/docs/changelog>

## OpenAI

### Which surface is the agent API

Two things carry the name, and a design "close to OpenAI" has to pick one.

| Surface | Status | What it is |
| --- | --- | --- |
| **Responses API** `POST /v1/responses` | GA, the core primitive | Items in, items out, tools, SSE events. "Recommended for all new projects." This is the wire format every other vendor copies. |
| **Agents API** `POST /v1/agents/sessions` | Public beta since 2026-09-10 (`OpenAI-Beta: agents=v1`) | An OpenAI-managed harness: stored agents, durable sessions, turns, sandboxes, vaults, automations. |
| Agents SDK | Open source | The loop runs in the caller's process: handoffs, guardrails, sessions, tracing. |
| Conversations API `/v1/conversations` | GA | A durable item store for Responses. |
| Chat Completions | Supported, second-class | For GPT-6 models, "tool calling requires the Responses API". |
| Assistants API | Shut down 2026-08-26 | |
| Agent Builder, reusable prompts | Shut down 2026-11-30 | |

OpenAI's own chooser: Agents API when OpenAI runs the loop, Agents SDK when the
caller runs it, Responses to build from scratch.

### State

- `store` defaults to true (kept at least 30 days). `previous_response_id`
  chains turns and is mutually exclusive with `conversation`.
- `conversation: "conv_..."` prepends that conversation's items and appends
  the new ones. Conversations persist until deleted.
- Stateless use replays every output item, encrypted reasoning included.
- The Agents API stores everything. A session copies the agent's configuration
  at creation and has statuses `idle`, `in_progress`, `requires_action`,
  `budget_reached`, `failed`. One root turn runs at a time, and a message sent
  mid-turn steers that turn.

### Wire format (Responses)

A message item is `{type:"message", role, content, phase?}` with roles `user`,
`assistant`, `system`, `developer`. **Responses message items have no `name`
field.** Chat Completions still documents `name` as "an optional name for the
participant ... to differentiate between participants of the same role"; it was
not carried over.

```json
{"type":"function_call","id":"fc_...","call_id":"call_unLAR8...",
 "name":"get_current_weather","arguments":"{\"location\":\"Boston, MA\"}","status":"completed"}

{"type":"function_call_output","call_id":"call_unLAR8...","output":"{...}"}
```

Every SSE event has `type` and `sequence_number`:
`response.created|in_progress|completed|incomplete|failed`,
`response.output_item.added|done`, `response.content_part.added|done`,
`response.output_text.delta|done`,
`response.function_call_arguments.delta|done`,
`response.mcp_call.in_progress|completed|failed`, and per-tool events.
WebSocket mode adds a client `response.steer`.

The Agents API has a parallel vocabulary: server events
`agent.session.idle|in_progress|requires_action`,
`agent.session.turn.created|completed`, `agent.session.turn.item.added|done`,
`agent.session.turn.output_text.delta`; client events posted to
`/v1/agents/sessions/{id}/events` as `{"events":[...]}` with types
`agent.session.input.message|cancel|tool_result|mcp_approval_request_result`.
Its stream does not replay; recovery is by listing items. This is close to
Anthropic's Managed Agents in shape.

### Tools

Remote MCP on Responses:

```json
{"type":"mcp","server_label":"stripe","server_url":"https://mcp.stripe.com",
 "authorization":"<oauth access token>","headers":{"X-Tenant":"..."},
 "allowed_tools":["a","b"],
 "require_approval":{"never":{"tool_names":["a"]}}}
```

- `authorization` is never stored: "you must send the `authorization` value in
  every Responses API creation request". The caller's app does the OAuth.
- **`connector_id` is "deprecated for models released after September 1,
  2026".** OpenAI's direction is bring your own MCP URL and your own OAuth.
  There is no first-party connector catalogue in the API any more.
- Approval: the response ends with an `mcp_approval_request` item; the caller
  answers with `{"type":"mcp_approval_response","approval_request_id":...,
  "approve":true}` on the next request.
- Hosted tools and MCP loop inside one response, capped by `max_tool_calls`.
  Function tools hand control back to the caller.
- A function tool may be `async: true`, and `namespace` groups functions.
- On the Agents API, vaults hold `static_bearer`, `mcp_oauth` and
  `environment_variable` credentials, attached with `vault_ids` and matched by
  server URL. An MCP tool entry there has `credential_id` and
  `request_metadata`.

### End-user identity

- `safety_identifier`: one hashed end-user id per request.
- `user` is deprecated, split into `safety_identifier` and `prompt_cache_key`.
- **No multi-participant concept anywhere**: not in Responses, Conversations,
  Agents API sessions or ChatKit. The session guides say "create one session
  per chat or thread" and "get the user's identity from your authenticated
  request".
- Nothing binds a credential to a particular human in a conversation.

### Tenancy, money, async

- Organization, then project, then keys. The Admin API can create a project
  and a key per customer, which is OpenAI's own reseller pattern.
- `usage` reports input, cached, cache-write, output and reasoning tokens;
  `tool_usage` reports built-in tool calls.
- `background: true` queues a response; a stream resumes with
  `GET /v1/responses/{id}?stream=true&starting_after=<sequence_number>`.
- Webhooks follow the Standard Webhooks specification and are thin:
  `{"type":"response.completed","data":{"id":"resp_..."}}`.

### Open Responses: the portable target

OpenAI announced **Open Responses** (<https://www.openresponses.org>) on
2026-01-15. It is now a Linux Foundation project, at version `2026-04-24`, with
an OpenAPI document and an acceptance-test page. The core is small:

- endpoints `POST /responses` and `/responses/compact`;
- the standard request fields, items and SSE events;
- **function tools only**. No `conversation`, no MCP tool, no built-in tools.

Its extension rules are normative and are what a superset must follow:

- **New item types** "MUST be prefixed with the implementor slug (for example,
  `acme:search_result`)". Clients "SHOULD be prepared to encounter unknown
  item types".
- **Hosted tools** are `{"type":"implementor_slug:tool_name"}`, each with a
  matching item type that round-trips.
- **New streaming events** MUST be slug-prefixed and "MUST NOT change the
  normative semantics of the core" stream.
- **Extra fields on existing schemas** are allowed: keep standard fields
  unchanged and "prefer optional fields".
- An API complies if it "implements this spec directly or is a proper
  superset".

Implementers confirmed from their own documentation: xAI (stateful), OpenRouter
(stateless), Azure (stateful), Amazon Bedrock. Vendors diverge on exactly the
parts outside the core: state, MCP, approvals, conversations.

### The compact endpoint

Read on 2026-12-17 for the PRD's decision to serve it.

- **Open Responses.** The reference lists `POST /v1/responses/compact`, added
  in version `2026-04-24`. Request: `model` (required), `input`,
  `previous_response_id`, `instructions`, `prompt_cache_key`. Response:
  `object: "response.compaction"` with `id`, `output`, `created_at` and
  `usage`. `output` may hold a `compaction` item with `id` and
  `encrypted_content`. The spec does not say whether the endpoint is
  required for compliance, which input items are kept beside the compaction
  item, or what `encrypted_content` must contain.
- **OpenAI.** Its guide calls the endpoint "fully stateless and
  ZDR-friendly", says the compacted window "generally contains more than
  just the compaction item. It can also include retained items from the
  previous window", and calls the item "opaque and not intended to be
  human-interpretable". `POST /responses` also compacts on its own with
  `context_management: [{type: "compaction", compact_threshold: N}]`.
- **OpenRouter.** No compact endpoint is documented. It passes
  `context_management` through on `POST /responses`, "supported for OpenAI
  models served by OpenAI or Azure"; other providers drop the field. The
  result is a `compaction` item with `encrypted_content` that only that
  upstream can read.

Sources: <https://www.openresponses.org/reference>,
<https://www.openresponses.org/openapi/openapi.json>,
<https://developers.openai.com/api/docs/guides/compaction.md>,
<https://openrouter.ai/docs/api_reference/responses/compaction.md>.

### Other

- The Agents SDK vocabulary developers now expect: agent, handoff, guardrail,
  session (a `get_items` / `add_items` / `pop_item` / `clear_session` protocol
  with SQLite, Redis, SQLAlchemy and other backends), interruption, tracing.
- OpenAI documents a **Cloudflare** environment provider for the Agents API: a
  reference Worker plus Containers, driven by session webhooks.

### Sources

- <https://developers.openai.com/api/docs/guides/agents.md>
- <https://developers.openai.com/api/docs/deprecations.md>
- <https://developers.openai.com/api/reference/resources/responses/methods/create.md>
- <https://developers.openai.com/api/reference/resources/responses/streaming-events.md>
- <https://developers.openai.com/api/docs/guides/conversation-state.md>
- <https://developers.openai.com/api/docs/guides/tools-connectors-mcp.md>
- <https://developers.openai.com/api/docs/guides/agents-api/sessions/events.md>
- <https://developers.openai.com/api/docs/guides/agents-api/tools/vaults.md>
- <https://developers.openai.com/api/docs/guides/safety-best-practices.md>
- <https://developers.openai.com/api/docs/guides/background.md>
- <https://www.openresponses.org/specification>
- <https://openai.github.io/openai-agents-python/sessions/>

## Anthropic

### Which surface is the agent API

Anthropic documents "two ways to build": the stateless **Messages API**
(`POST /v1/messages`, you own the loop) and **Claude Managed Agents** (beta
`managed-agents-2026-04-01`), a hosted harness with stored agents and
long-running sessions. Managed Agents is the agent API. The Claude Agent SDK is
Claude Code as a library and runs in the caller's own process; the Tool Runner
is an SDK helper over Messages, not a separate API.

### Resource model

| Resource | Prefix | Owns |
| --- | --- | --- |
| Agent | `agent_` | `name`, `model`, `system`, `tools`, `mcp_servers`, `skills`, `multiagent`, `metadata`. Versioned; every changing update makes a new immutable version. |
| Environment | `env_` | Where tools run: `config.type` is `cloud` or `self_hosted`. |
| Session | `sesn_` | A pinned agent version, an environment, `resources`, `vault_ids`, `budget`, `metadata`, usage, the event log and a container. Statuses `rescheduling`, `running`, `idle`, `terminated`. |
| Event | `sevt_` | Append-only log entry with `id`, `type`, `processed_at`. |
| Vault and credential | `vlt_` | Stored secrets. Workspace-scoped. Up to 20 credentials per vault. |
| Memory store | `memstore_` | Text files mounted into the session. |
| Deployment | `depl_` | A cron schedule that starts sessions. |

A session names its agent as `"agent_abc"`, as `{type:"agent", id, version}`,
or as `{type:"agent_with_overrides", id, model?, system?, tools?, mcp_servers?,
skills?}`. After creation only `tools` and `mcp_servers` can change, and only
while the session is idle. `vault_ids` cannot change after creation.

### Wire format

```json
POST /v1/sessions
{"agent":{"type":"agent","id":"agent_abc123","version":1},
 "environment_id":"env_abc123",
 "vault_ids":["vlt_abc123"],
 "metadata":{"key":"value"}}

POST /v1/sessions/{id}/events
{"events":[{"type":"user.message","content":[{"type":"text","text":"Hello"}]}]}

GET /v1/sessions/{id}/events/stream     (SSE)
```

Events a client sends: `user.message` (content only), `user.interrupt`,
`user.tool_confirmation` (`tool_use_id`, `result: allow|deny`),
`user.custom_tool_result`, `user.define_outcome`, `system.message`.

Events a client receives: `agent.message`, `agent.thinking`, `agent.tool_use`
and `agent.tool_result`, `agent.mcp_tool_use` and `agent.mcp_tool_result`,
`agent.custom_tool_use`, `session.status_running|idle|rescheduled|terminated`,
`session.usage`, `session.error`, `span.model_request_start|end`, thread and
workflow events, and an echo of everything sent.

An idle event carries a stop reason: `end_turn`, `requires_action` (with the
event ids waiting on the client), `budget_reached`, `retries_exhausted`.

The stream has no replay. On reconnect a client opens the stream, lists
`GET /v1/sessions/{id}/events`, and dedupes by event id. Messages may be sent
while the session is running; they queue and are answered in order.

### Tools and permissions

- A built-in toolset (`agent_toolset_20260401`: bash, file tools, web search
  and fetch) that runs in the session's container.
- MCP servers declared on the agent as `{type:"url", name, url}` with **no
  auth field**, plus an `mcp_toolset` tool that enables them.
- Custom tools (`{type:"custom", name, description, input_schema}`) that the
  client executes: the server emits `agent.custom_tool_use` and waits for
  `user.custom_tool_result`.
- A permission policy per tool: `always_allow`, `always_ask`, or `auto` (the
  server judges each call). On `ask` the session idles until the client sends
  `user.tool_confirmation`. Under `auto`, the documentation says all
  `user.message` text "counts as your intent", meaning the operator's.

### Credentials: one identity per session

Credential types are `mcp_oauth` (with refresh, which Anthropic performs),
`static_bearer`, `environment_variable` (substituted at egress so the sandbox
never sees the value), and `wag` (the agent authenticates as itself).

The documentation describes a vault as "the collection of credentials
associated with an end user" and advises managing "your users at the session
resource granularity". That is a one-user-per-session model, and the matching
rule confirms it:

- credentials match by MCP server URL;
- "when multiple vaults contain a matching credential, the first vault with a
  match wins";
- "a session uses one credential for each server URL";
- `vault_ids` is fixed at creation.

Attach Alice's and Bob's vaults to one session and every Gmail call uses
Alice's token, whoever asked. No event reports which credential a call used.
The only way to act as the right person today is a custom tool, where the
caller's own process holds the credentials and picks one.

### End-user identity

There is none in Managed Agents. `user.message` has no `name`, `author` or
`user_id`. Sessions have no end-user field. User profiles (`uprof_`, sent as
the `anthropic-user-profile-id` header) exist for the Messages API, and the
documentation says Managed Agents sessions ignore that header.

### Self-hosting

Two forms, and the second is a direct precedent for Rally's open source tier:

1. **Self-hosted sandboxes.** The loop and the event log stay at Anthropic;
   tools run in the customer's container. A worker long-polls a per-environment
   queue with an environment key, outbound only.
2. **Self-hosted Managed Agents.** `cma-server` runs the whole service with
   "the same API, so the SDK and the `ant` CLI work with your server". It
   stores agents, sessions and history in PostgreSQL, sends inference to the
   Claude API, Bedrock, Vertex, Foundry or a model gateway, and adds a
   pluggable secret manager. It is proprietary, available through the account
   team, and serves "one tenant at one trust level" per deployment.

### Async and money

- Webhooks are thin (`{type, id, data:{type, id, organization_id,
  workspace_id}}`), signed, and tell the receiver to fetch the session.
- A session budget is a hard list-price cap; at the cap the session idles with
  `budget_reached`.
- Billing is tokens at list rates plus $0.08 per session-hour while running.
  `session.usage` reports tokens and a `list_cost`. There is no markup or
  reseller mechanism, and linked billing (a customer's own Claude organization
  pays) does not cover Managed Agents.

### What assumes a single user

- `user.message` has no author; the model sees one `user` role.
- One credential per MCP server per session, fixed at creation.
- `user.tool_confirmation` and `user.custom_tool_result` carry no identity.
- Under `auto`, all user text is one party's intent.
- One budget, one usage total, one interrupt that stops everything, one queue.
- Webhooks identify the organization and workspace only.

### Sources

- <https://platform.claude.com/docs/en/managed-agents/overview>
- <https://platform.claude.com/docs/en/managed-agents/reference>
- <https://platform.claude.com/docs/en/managed-agents/vaults>
- <https://platform.claude.com/docs/en/managed-agents/events-and-streaming>
- <https://platform.claude.com/docs/en/managed-agents/self-hosted>
- <https://platform.claude.com/docs/en/managed-agents/self-hosted/differences>
- <https://platform.claude.com/docs/en/api/beta/sessions/create>
- <https://platform.claude.com/docs/en/api/beta/sessions/events/send>
- <https://platform.claude.com/docs/en/manage-claude/user-profiles/attribute-requests>
- <https://platform.claude.com/docs/en/manage-claude/oauth-apps/linked-billing>

## xAI (Grok)

The documentation now lives at `docs.grok.com`; the API host is still
`https://api.x.ai`.

### Which surface is the agent API

The **Responses API** (`POST /v1/responses`) with server-side tools, which xAI
calls agentic tool calling. There is no agent, assistant or thread object.

| Surface | Path | Status |
| --- | --- | --- |
| Responses | `POST /v1/responses` | Recommended. "All new capabilities delivered here first." |
| Responses over WebSocket | `wss://api.x.ai/v1/responses` | Released May 2026 for tool-heavy loops. |
| Chat Completions | `POST /v1/chat/completions` | Labelled deprecated. Function calling only, no server tools. |
| Anthropic-compatible | `POST /v1/messages` | "Fully deprecated". |
| gRPC (`xai-sdk`) | `client.chat.create` | Supported; the same tools under other names. |

A second family, Grok Build, is documented beside it and is not an inference
API: a Cloud Agents API for coding agents, an Agent SDK (`@grok/agent-sdk`),
and a hosted Grok Bot. The Agent SDK matters here for one feature, below.

### State

A stored **response** is the only inference object. `store` defaults to true
with 30-day retention, and `previous_response_id` chains turns. There is no
Conversations API. The stateless alternative is to resend output items,
including `reasoning.encrypted_content`; that is required under zero data
retention. `POST /v1/responses/compact` returns a `compaction` item that is
accepted as input.

### Wire format

```json
{"model":"grok-4.7","stream":true,
 "input":[{"role":"user","content":"..."}],
 "tools":[{"type":"web_search"},{"type":"x_search"},
  {"type":"mcp","server_url":"https://mcp.deepwiki.com/mcp","server_label":"deepwiki"},
  {"type":"function","name":"get_temperature","description":"...","parameters":{"type":"object","properties":{}}}]}
```

Output item types: `message`, `reasoning`, `function_call` (client tool: the
request ends and the caller runs it), `web_search_call`,
`code_interpreter_call`, `file_search_call`, `mcp_call`, `custom_tool_call`
(reused for X search), `image_generation_call`. A client returns
`{"type":"function_call_output","call_id":...,"output":...}`.

Streaming uses the OpenAI Responses event names (`response.created`,
`response.output_item.added`, `response.output_text.delta`,
`response.completed`), each with a `sequence_number`.

### Tools

- Server tools run inside one request. A client function call ends the request
  and the caller continues with `previous_response_id`.
- Remote MCP: `{type:"mcp", server_url, server_label, allowed_tools?,
  authorization?, headers?}`. `require_approval` and `connector_id` are "not
  currently supported". Credentials are per request: one `authorization` per
  `mcp` entry.
- `max_turns` caps assistant and tool turns per request.

### End-user identity

- `safety_identifier` (September 2026) is an opaque hashed end-user id for
  abuse attribution. The documentation names OpenRouter and Vercel AI Gateway
  as its intended users, so it is built for gateways reselling through one key.
- `name` is accepted on user messages only, described as an end-user
  identifier.
- The inference API has no concept of several human participants.

### The nearest prior art for per-person credentials

xAI's **Agent SDK** has per-user MCP connections, declared
`credentials: "individual"` or `"shared"`:

- an individual connection's calls run "as the signed-in person whose message
  started the turn";
- unattended turns are refused, and it "never falls back to a shared account";
- "in a shared thread, each person sees and settles only their own Connect
  prompt".

This is the same rule Rally already enforces (a personal connection is usable
only by its owner as principal), shipped as an SDK feature for agents deployed
into shared chat tools. It is a framework, not an inference API, and it does
not model the conversation itself.

What the Agent SDK is: agents as code, a folder of Markdown and TypeScript
(`bot/mcp-connections/`, `bot/channels/`, `bot/tools/`), run on Grok Build
hosting or with `agent-sdk serve` on the developer's own machine. The package
was `@cursor/bdk` before. Its licence was not checked.

How the feature is declared:

```typescript
// bot/mcp-connections/linear.ts
export default defineConnection({
  cursorAccount: true,
  credentials: "individual",
  servers: ["Linear"],
});
```

Its limits, each from the per-user connections guide:

- It needs `cursorAccount: true`, so it covers only connectors a person
  authorized in their own Grok Build account. A connection with the
  developer's own URL and headers rejects `credentials`.
- It is "available to teams where Grok Build has enabled the feature".
- It works only on Grok Build hosting. Local runs "don't sign turn users".
- The person must be a member of the deployment's team with a linked account.
  In Slack an unlinked sender gets a **Link Account** button only they see; a
  linked sender without the connector gets a **Connect** card only they see.
- A request made with a team service-account API key "carries no user
  identity", so individual connections refuse it. A developer's backend
  therefore cannot use the feature for its own product's end users.
- Schedules, webhooks and Microsoft Teams turns are refused for the same
  reason.
- "Any MCP server declared on an individual connection is withheld from
  shared sign-in on the same deployment."
- An individual connection cannot set `advertiseTools`, tool filters or
  `optional`, and a server tool cannot call it through `ctx.host.mcp`,
  "because host calls run without a turn user".

Around it, the session model is single-owner: "Sessions belong to the
principal that created them. Another caller gets `403`." Several people share
a session only through a Slack thread, where the channel is the caller. A
connection may instead take an `auth: async (session) => ({headers})` callback
that "runs on the host before every turn ... so the model never sees or
chooses the account"; that is per session, not per person.

A busy session takes a new message by one of two policies: `preempt`
(interrupt the running turn; the HTTP default) or `coalesce` (the running turn
"may pick up the follow-up at a tool boundary, and the rest become one turn
when it finishes"; the Slack default). Each send has a `deliveryId`, reported
back on `nudge.delivered` or `message.received`. This matches Rally's `steer`
and `queue`.

Not described in the pages read: how a speaker is named to the model, any
roster of participants, any decision about whether a message is addressed to
the agent, or any per-person instructions.

### Money and async

- Every response reports its exact billed cost, tools included, as
  `usage.cost_in_usd_ticks` (1 USD is 10^10 ticks).
- Server tools are billed per successful call on top of tokens.
- A team is the billing unit; API keys carry ACLs and rate limits. There is no
  per-end-user billing primitive.
- `background` is unsupported and there are no inference webhooks. Long runs
  are held connections or the WebSocket (59 minutes at most).

### Compatibility

The OpenAI SDK works unchanged against `https://api.x.ai/v1`. The OpenAPI
specification's comments cite "Open Responses compatibility". Deviations:
`metadata`, `truncation`, `background` and `strict` are accepted and ignored;
some OpenAI-only tool fields are rejected with a 400. `metadata` is "not
supported, only maintained for compatibility", so it does not round-trip
application data.

xAI extends the format by adding tool `type` values (`x_search`), extra fields
on OpenAI tool types, new top-level request fields (`max_turns`), vendor
`include` values, and vendor usage fields.

### Sources

- <https://docs.grok.com/llms.txt>
- <https://docs.grok.com/developers/rest-api-reference/inference/responses.md>
- <https://docs.grok.com/developers/tools/overview.md>
- <https://docs.grok.com/developers/tools/remote-mcp.md>
- <https://docs.grok.com/developers/faq/security.md>
- <https://docs.grok.com/developers/cost-tracking.md>
- <https://docs.grok.com/developers/advanced-api-usage/websocket-mode.md>
- <https://docs.grok.com/build/agents-window/agent-sdk/guides/per-user-connections.md>
- <https://docs.grok.com/openapi.json>

## What this repository already has

A map of the current tree against the new direction. Paths are from the
repository root.

### The pieces

| Piece | Where | State |
| --- | --- | --- |
| Loop kernel (**Bind**) | `packages/bind` | In-repo package, vendored 2026-11-09 from the sibling Monad repository. Depends only on `zod`. Owns turn and tool iteration, plugin and skill disclosure, transcript healing, provider routing with a circuit breaker. Its transcript type is OpenAI Chat Completions messages. |
| Host adapter | `packages/agent-harness` (`runHarnessWithBind`, `RunHarnessInput`) | A callback-port interface (`persistActivation`, `reauthorizePlugin`, `beforeToolCall`, `compaction`, and others) around Bind, with the OpenRouter and Azure clients. Rally prompts and plugins are mixed in. |
| Conversation object | `apps/api/src/durable-objects/agent-loop-do.ts` (9,033 lines) | One persistent loop per conversation, held by a renewable SQL lease and an alarm. Recovers after eviction from the lease, frozen run scope, tool receipts and stream checkpoint. |
| Ordered transcript | `durable-objects/ordered-transcript-sqlite/` | Shared facts with two orderings: `transcript_sequence` for people and `loop_sequence` for the model. |
| Connectors | `packages/connectors` | Registry, manifest, one credential door (`withAuthorizedConnection`), and a generic hosted-MCP pass-through with discovery, dynamic client registration, PKCE and refresh. |
| Metering | `apps/api/src/services/usage-metering.ts` | One idempotent `UsageEvent` per model call, in micro-USD of provider cost. |

### Model routes

Streamed OpenRouter turns already use OpenRouter's **Responses API**
(`openRouterResponsesRequest`, `toResponsesInput`,
`createResponsesStreamReducer` in `packages/agent-harness/src/index.ts`). Azure
turns use Chat Completions. Storage stays in Chat-message shape and the client
translates at the boundary. There is no Anthropic Messages path.

### Multi-person, as built

- **Participants** are rows in the conversation object:
  `participants(user_id, participation_reason, added_by_user_id, status,
  participant_epoch, ...)`. Sending a message seats its author; an accepted
  mention seats the person mentioned.
- **Authorship** is stored per turn (`participant_transcript_turns.actor` is
  `human`, `assistant`, `external` or `system`, with `author_user_id`), and a
  pending input freezes the author's name and avatar.
- **Speaker identity reaches the model as a trailer** on each `role:"user"`
  message: `<rally_author>{"person_id":...,"display_name":...}</rally_author>`,
  with `<rally_mentions>` beside it. A person who types those tags has the
  bracket escaped (`withoutForgedAttribution`). The OpenAI `name` field is not
  used.
- **A person's own instructions** ride inside their own user message as
  `<user_system_prompt>`, never in the system prompt, with a line telling the
  model to ignore them for other people's requests.
- **Addressing** is a classifier (JEV) that labels each human message
  `agent_action`, `human_only`, `both` or `uncertain`. A message between people
  is written to the transcript without starting a run, under the header
  `SAID TO THE ROOM, NOT TO RALLY`.
- **Two people at once**: each queued input becomes its own activation and
  carries its sender's execution principal. Pending inputs are visible to all
  and can be reordered. `runMode` is `steer` or `queue`.
- **Read state** is a per-person cursor over an attention ordinal
  (`member_attention`).

### Whose tools, whose credentials

This is the part no provider API has.

- The acting identity is an `ExecutionPrincipal`: `{type:"user", userId}` or
  `{type:"workspace", workspaceId}`.
- Connection eligibility is one filter in `loadHarnessTools`
  (`apps/api/src/services/integrations.ts`): a connection is offered when it is
  workspace-scoped, or personal and owned by the principal, or personal and
  owned by a person who delegated to this Sidekick.
- "A conversation participant does not expose their personal connections by
  joining." Each person's turn sees their own personal connections plus the
  shared ones.
- Each eligible connection becomes a plugin, narrowed to its granted scopes and
  frozen for the run. Authority is checked again before every model call and
  every tool call, and within an attempt the checks can only remove authority.
- A tool is never hidden because of who started the turn. It is offered and
  refuses by name with a recovery sentence (`refusingTool`, `TOOL_REFUSALS`).
- Sidekick delegation adds per-operation account choice
  (`executeSidekickAccountOperation`): try an eligible person's account, fall
  back only on a refusal the adapter marks as having had no effect.
- Tokens are AES-GCM encrypted per connection and per owner in
  `connector_connections`, with a `CHECK` that a personal connection has an
  owner and a workspace one does not.

### What is missing for an API

1. **No API keys or service accounts.** Token audiences are `desktop` and
   `mcp` only. Every route assumes a Rally user session.
2. **No third-party end users.** People are rows in Rally's own `users` and
   `workspace_members`.
3. **No agent definition outside a Sidekick.** Prompts and the loop-type matrix
   are wired to Canvases and Sidekicks.
4. **No HTTP conversation surface.** A conversation is driven over a ticketed
   WebSocket with desktop-only frames. There is no "send a message, stream the
   reply" endpoint and no OpenAI- or Anthropic-shaped surface.
5. **No client-executed tools.** Tools are server-side plugins. Nothing returns
   a tool call to the caller.
6. **No storage interface.** Durable Object SQL is called directly. A
   self-hoster gets Cloudflare or nothing.
7. **No markup.** Usage is passed through at provider cost against plan
   credit, billed per Organization. The per-call cost is exact, so a multiplier
   has one obvious home (`emitInferenceUsage`).

### Licence

`LICENSE` is AGPL-3.0 and `LICENSING.md` declares a dual licence,
`AGPL-3.0-only OR LicenseRef-Rally-Commercial`, with a CLA for outside
contributors. One discrepancy to settle before an open source release: the
`agent-harness.md` changelog of 2026-11-09 calls `packages/bind` "MIT-licensed
runtime source from Monad", while its `package.json` now carries the dual
licence.

## What the repository's history holds

Read from the full history of `main`: 11,263 commits from 2026-07-31
(`af8d51444`) to 2026-12-14 (`66e70f724`). Retired documents and changelogs
were read at their last commits; most deleted code was sized, not read line by
line. Each entry can be opened with `git show <hash>:<path>`.

### Timeline

| Era | Dates | Commits | Product shape |
| --- | --- | --- | --- |
| Prototype | 07-31 to 08-17 | `af8d51444` .. `7f71a8b84` | Work streams: a multiplayer room per task with the agent in it. One D1, one room object, a Workflow per run. |
| Durable Object hierarchy | 08-19 to 09-19 | `4e4cf11c8` .. `431e3dd0e` | WorkspaceDO, WorkstreamDO, one loop per substream. Private by default, Projects, Sidekicks, agent teams. |
| Spaces | 09-20 to 10-10 | `fc48d1fbd` .. `3fe286b01` | Organization, Space, Channel, Breakout. Slack rooms bound to Spaces. |
| Channels and Threads | 10-10 to 11-09 | `06256db84` .. `ce6157e65` | Same storage, renamed. Merge-back, memory, Sidekick delegation, Code Mode. |
| Canvases and Sidekicks | 11-09 to now | `128d42bae` .. `66e70f724` | A Canvas (chat plus artifacts) and Sidekicks. |

`ce6157e65` (2026-11-09) is the last commit with the whole multi-person
product. The pivot merge `128d42bae` deleted 520 files and about 156,000
lines. Its stated reason: the Channels, Threads and Breakouts product "failed
to win market interest"; the evidence "is not recorded here".

### Deleted or reduced, ranked by value to the API

| # | Subsystem | Last full | Verdict |
| --- | --- | --- | --- |
| 1 | **Represented send** (Sideline): a directed "can impersonate" grant lets one authenticated principal post as another member. The represented person stays the author; a separate audit keeps who acted; access is checked as the represented person. `services/impersonation-service.ts` (298 lines), `packages/contracts/src/impersonation.ts`. | `ce6157e65` | **Take the code.** It is a developer's backend holding one API key and posting for its end users. |
| 2 | **External conversation bindings**, room half: a generic map from `(installation, path[])` to a conversation with `deliver / hold / spawn / suspended / none`. Nothing in the key is Slack-specific. Storage survives at HEAD. | `ce6157e65` | **Take the code.** It is "a third party's chat surface is a session". |
| 3 | **Slack rooms as multi-human conversations**: a channel bound to a Space, where anyone in the room could continue a conversation with one agent, across linked, unlinked and unmappable identities. `services/slack-agent-service.ts` (4,966 lines then, 2,829 now). | `ce6157e65` | Take the design and its changelog. The only place several humans in different identity states ran against one agent. |
| 4 | **Prepared conversations** (session import): ordered user and assistant content with provenance, made into a conversation without claiming Rally executed it. `docs/session-import.md`. | `ce6157e65` | Take the design. It is "create a session from a client-supplied `messages[]`". |
| 5 | **Breakouts**: a private child conversation with its own roster, started from a versioned context recipe. `substream-context.ts` (327), `docs/substream-creation.md`. | `ce6157e65` | Take the design for a fork endpoint. Leave merge-back. |
| 6 | **Three competing storage designs** for the same contract: Durable Objects, Supabase/Postgres, and a hybrid. The comparison recommended Postgres authority with "a clean WorkstreamDO extraction boundary"; the team built Durable Objects, and why is not recorded. `docs/PRDs/2026-08-15_*`, `2026-08-16_hybrid-*`. | `eef27f70e` | Take the design. It is a worked answer to a storage hook for self-hosters. |
| 7 | **The prototype server**: the whole product in 51 server files, with a REST surface close to an agent API (`POST /workstreams`, `/:id/messages`, `/:id/participants`, `/:id/stop`, `GET /:id/socket`). | `bbfc04c17` | Design only. It shows how small the contract is. |
| 8 | **Generic inbound webhook connector** and **per-conversation email addresses**. | `10769805d`, `6ca2e41a8` | Design only. The only third-party ingress the product ever had. |
| 9 | **Space access sources**: one object lending readers to another. "It was correct, and expensive." `docs/space-access-sources.md` at `ce6157e65` has twelve lessons. | `bcef1fac7` | Lessons only. Read before layering shared tools over personal ones. |
| 10 | Spaces, Channels, listing rules, the hosted parent (about 11,000 lines). | `ce6157e65` | Leave. Product hierarchy, not API machinery. |

### Never existed

- **A per-call tool approval flow.** Searches for eight approval identifiers
  across all history returned no commits. The prototype's contract already
  said writes "execute without a global approval gate".
- **A public API, SDK or API key surface.** The first external programmatic
  surface is `apps/mcp` (2026-11-09), which is in the tree today.
- **A rule for whose authority applies when a second person steers another
  person's live run.**

### Harness lineage

A hand-rolled OpenRouter loop in a Workflow (08-02) was replaced by
`@juno-ai/bind` within two days; the reason is not recorded. The loop moved
into a per-conversation Durable Object (08-17 to 08-28). Model routing gained
the OpenRouter SDK (08-29), Azure-first routes, and the Responses API (10-09).
Bind was vendored into `packages/bind` on 11-09 because a kernel change
"needed a Monad change and a separate package release". The licence record on
Bind is inconsistent: one pull request calls the import MIT-licensed, and the
relicensing commit `fb5f9c6ec` says it "was private and never published under
MIT".

### Lessons the changelogs record

These were each learned by shipping the other answer first.

1. **Authority is per message, never per session.** A Slack thread was pinned
   to whoever linked first, and a colleague was told the thread "is already
   running with another Rally member's personal authority". Reversed
   2026-08-12: "Each message runs as whoever sent it." A "continue as me"
   button was rejected as "still asking a conversation to have one owner".
2. **Silence is not invisibility.** Messages judged human-to-human never
   reached the model: "a product defect in every room with more than one
   person in it" (2026-09-05). They are now appended as "said to the room"
   turns.
3. **Every human turn names its author.** "A work stream has more than one
   participant, so 'the user' is not a run-level fact" (2026-09-11). A run
   asked to message "me" searched the directory for the string `me`.
4. **Ordering beats delivery mechanics.** An unaddressed "Agreed" landed above
   the queued request it agreed with; an open question takes its answer out of
   turn; a new room message cancels a stale question that had blocked a queue
   "for days".
5. **Long work must not block the room.** "Three participants were having a
   fluid conversation until Rally began a long-running task." The fix was
   background agents in child conversations.
6. **The first message needs its own decision.** Naming a conversation or
   addressing a colleague "elicited an unwanted agent reply".
7. **Lending an account and supplying events are two grants, each given by
   the person's own act.** Delegation was "one boolean per person" that "an
   agent could enroll a member" into "with no act of theirs". It was split.
8. **A shared room widens trust.** A per-person sandbox "deleted its files,
   each time a different person acted". Reversed to one shared sandbox,
   accepting that a file fetched through one person's connector is readable by
   every participant's runs.
9. **Routing content across audiences needs a source-to-target fence.** "A
   missing viewer and one permitted viewer are both insufficient authorization
   for a wider target."
10. **A memory the model must choose to write goes unwritten.** "Nine memories
    across every production Organization after two months."
11. **Do not mint hidden conversations**, and do not stack parent objects: a
    three-layer design was collapsed because every request paid two sequential
    parent calls while "the busiest Channel parent in production held 4
    children".
12. **Private by default.** Workspace-readable creation leaked Slack
    private-channel conversations.

## How a self-hoster extends a Durable Object server

Read from Cloudflare's documentation and the named projects' repositories on
2026-12-17. Nothing was run in workerd.

The PRD later dropped Durable Objects (key design decision 12), so the server
this section describes is not the one proposed. It is kept as the evidence
against extending a base class and for a thin template over a package.

### Five mechanisms

| Mechanism | The self-hoster writes | Upgrade story | Main risk |
| --- | --- | --- | --- |
| Class extension (`extends Agent`, `extends Server`) | A subclass overriding hooks | `npm update`, but a subclass couples to protected internals | Our internals become public API |
| **Factory returning a finished class** | A config object of functions, then one `export` line | `npm update`; the port interfaces are the only contract | The constructor is fixed, so config is module-scope or read from `env` |
| Service binding with a `WorkerEntrypoint` | A second small Worker | Independent deploys; the bound Worker deploys first | Deploy ordering, two configs |
| Dynamic Workers, Workers for Platforms | Code strings or uploaded scripts | Code lives in data | Beta status and extra billing, for code the self-hoster already trusts |
| Template or fork | Everything | Manual merges | Drift; every fix is a merge conflict |

### What Cloudflare's own libraries do

- **Re-exporting a finished class is a shipped idiom.**
  `export { YServer as MyYServer } from "y-partyserver"` and
  `export { S3Gateway } from "@cloudflare/sandbox"`.
- **A factory that returns a configured class is too.** Sentry documents
  `export const MyDurableObject =
  Sentry.instrumentDurableObjectWithSentry((env) => options, Base)`. The
  options callback takes `env`, which is how config reaches bindings.
- **The constructor cannot change.** "Developers cannot add or update
  parameters from the constructor." It is always `(ctx, env)`.
- **The export name is permanent identity.** A rename needs a tombstone and
  three deploys. Since 2026-07-04 a declarative `exports` map replaces
  `migrations`; the switch is one-way, and `apps/api/wrangler.global.jsonc`
  still uses `migrations`. "A class that appears only in your code is ignored
  until you declare it", so each object class added later is a config edit for
  every self-hoster.
- **The Agents SDK is moving from inheritance to composition.** `agents` is at
  0.37.0 and pre-1.0. Its runtime documentation now describes `Agent` as "a
  preset of the same runtime" and shows capabilities installed on a plain
  Durable Object, each taking its dependencies through a constructor.
- **Building the conversation object on `Agent` would fight it.** The SDK's
  lifecycle "installs the `fetch`, `alarm`, `webSocketMessage` handlers ... Do
  not define those methods yourself" and "owns the object's single alarm".
  `AgentLoopDO` overrides both and has its own schema and leases. No multi-user
  chat guide was found in the Agents documentation.
- **Service bindings** are documented as "zero overhead or added latency ...
  both Workers run on the same thread", with no extra request fee.
  `ctx.exports` (on by default from compatibility date 2025-11-17) gives the
  same call to a `WorkerEntrypoint` exported from the *same* entry module,
  with no second deploy; the Sandbox SDK uses it.
- **Dynamic Workers** need the paid plan and bill per loaded Worker. They fit
  code the operator does not trust (Code Mode), not a self-hoster's own hooks.
- **Projects that stay upgradable keep the template thin and the logic in
  npm**: EmDash (`emdash({ database: d1() })`), OpenAuth
  (`issuer({ storage, ... })`), `agents-starter`. The Deploy to Cloudflare
  button copies the repository with no upstream link, lacks full monorepo
  support, and applies D1 migrations from the `deploy` script.

### Storage a hook could switch between

| Backend | Transcript | Participant credentials | Usage ledger |
| --- | --- | --- | --- |
| Durable Object SQLite (10 GB per object, synchronous, 30-day recovery) | Best | Fine if encrypted | A per-conversation buffer only |
| D1 | Poor: cross-object and asynchronous | Workable | Good default |
| Hyperdrive to the self-hoster's Postgres | As a mirror, not on the loop's write path | Good | Best where billing already lives there |
| R2 | Archives and large payloads | No | Raw dumps |
| KV | No | No: stale reads on revocation | No |
| Secrets Store | n/a | No: account-level static secrets, still open beta | n/a |

### Sources

- <https://developers.cloudflare.com/agents/runtime/>
- <https://developers.cloudflare.com/agents/runtime/lifecycle/>
- <https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/>
- <https://docs.sentry.io/platforms/javascript/guides/cloudflare/install/wrangler.md>
- <https://github.com/cloudflare/partykit/tree/main/packages/y-partyserver>
- <https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/>
- <https://developers.cloudflare.com/workers/runtime-apis/context/>
- <https://developers.cloudflare.com/dynamic-workers/pricing/>
- <https://developers.cloudflare.com/workers/platform/deploy-buttons/>
- <https://developers.cloudflare.com/sandbox/coding-agents/openai-agents-api/>

## How comparable servers and SDKs let a developer plug in

Read from each project's documentation or source on 2026-12-17. Nothing was
run. Where no complaint or praise was found, none is recorded.

### What each one offers

| Project | Storage hook | Identity | Other hooks |
| --- | --- | --- | --- |
| OpenAI Agents SDK (TypeScript) | `Session` interface, 5 methods: `getSessionId`, `getItems`, `addItems`, `popItem`, `clearSession` | Caller's own | Event emitters, guardrails, `needsApproval` |
| OpenAI ChatKit server (Python) | Subclass `Store` with 11 abstract methods | A `context` object the developer builds and passes to `server.process(body, context)` | Subclass `ChatKitServer.respond` |
| OpenRouter Agent SDK | `StateAccessor`: `load()` and `save(state)` over one versioned blob | Caller's own | `hooks` object keyed by event, with matchers; `PreToolUse` returns `{ mutatedInput?, block? }` |
| Claude Agent SDK | `SessionStore`: required `append(key, entries)` and `load(key)`, four optional methods, shipped conformance suite | Caller's own | `hooks` keyed by event with matchers; `canUseTool` callback |
| Anthropic `cma-server` (self-hosted Managed Agents) | None in code. One YAML file: `store.backend: memory \| postgres` | OIDC issuers in config | None; no webhooks, follow the stream |
| Vercel AI SDK | No interface; the developer calls their own save from `onEnd` | Caller's own | Plain callback options on `ToolLoopAgent` |
| Mastra | Class hierarchy, nine storage domains; `MemoryStorage` alone has 10 abstract methods | Caller's own | n/a |
| LangGraph | `BaseCheckpointSaver`, 5 abstract methods; self-hosted server loads code by path from `langgraph.json` | `@auth.authenticate` callback returns identity plus tokens | `@auth.on` ownership filters |
| better-auth | Factory returning an object of 10 CRUD methods, capability flags, shipped test suite | n/a | Plugin object: `endpoints`, `schema`, `hooks.before/after` with matchers |
| LiteLLM proxy | Config | `custom_auth` function named in `config.yaml` | `CustomLogger` subclass: pre-call, post-call, moderation, log-success with cost |
| Liveblocks (hosted) | None | Developer backend mints a signed token per user | Signed webhooks |
| PartyServer | n/a | `onBeforeConnect` gate at the router | `extends Server` with `onConnect`, `onMessage`, `onAlarm` |

### Patterns

- **Seven hook points recur**: authenticate the request; before user input is
  accepted; before a tool call, with rewrite or block; after a tool call;
  after each model call, carrying usage; at turn end; load and save state.
- **In TypeScript, a plain interface or object is the common storage hook.**
  Abstract classes are the Python habit (ChatKit, LiteLLM) and appear in
  TypeScript only in LangGraph, Mastra and PartyServer.
- **Conversation-state interfaces are small**: 2 methods (OpenRouter), 2
  required plus 4 optional (Claude), 5 (OpenAI, LangGraph). Generic database
  adapters run to 10 to 19 methods and survive by shipping first-party
  adapters.
- **Three projects ship a conformance suite** for adapter authors: Claude Agent
  SDK, LangGraph, better-auth.
- **Three identity patterns**: a trusted server key plus an asserted id
  (ChatKit, LiteLLM customer headers, the provider APIs); an authenticate
  callback inside the server (LangGraph, LiteLLM, PartyServer); a short-lived
  signed token minted by the developer's backend for clients that connect
  directly (Liveblocks).
- **Three secret patterns**: pass per request and never store (OpenAI MCP
  `authorization`); resolve at call time from the developer's store (LangGraph
  returns tokens from its auth callback); a vault reference with server-side
  refresh (Managed Agents). `cma-server`'s `agent_identity` signs a five-minute
  JWT carrying `actor_sub`, so an MCP server can verify the caller with no
  stored secret.

### Recorded pain

- **Mastra's v1 migration changed the store API**, so custom stores had to be
  rewritten. A wide class hierarchy is a wide contract.
- **Vercel AI SDK skips `onFinish` when a stream is aborted**, so messages are
  lost unless the developer adds `consumeStream`. Persistence left to a
  completion callback fails on the abort path.
- **OpenAI Agents JS issue #701**: sessions combined with approval-resume
  duplicated `function_call` items. Two owners of one transcript disagree.
- **LangGraph's documentation warns of breaking changes in minor versions** of
  the checkpointer; a forum thread calls the base class unclear.

### Sources

- <https://openai.github.io/openai-agents-python/sessions/>
- <https://github.com/openai/openai-agents-js/blob/main/packages/agents-core/src/memory/session.ts>
- <https://github.com/openai/openai-agents-js/issues/701>
- <https://github.com/openai/chatkit-python/blob/main/chatkit/store.py>
- <https://openrouter.ai/docs/agent-sdk/call-model/api-reference>
- <https://openrouter.ai/docs/agent-sdk/call-model/lifecycle-hooks>
- <https://platform.claude.com/docs/en/managed-agents/self-hosted/configuration-reference>
- <https://code.claude.com/docs/en/agent-sdk/session-storage>
- <https://code.claude.com/docs/en/agent-sdk/hooks>
- <https://ai-sdk.dev/docs/troubleshooting/stream-abort-handling>
- <https://github.com/mastra-ai/mastra/blob/main/packages/core/src/storage/domains/memory/base.ts>
- <https://mastra.ai/guides/migrations/upgrade-to-v1/storage>
- <https://github.com/langchain-ai/langgraphjs/blob/main/libs/checkpoint/src/base.ts>
- <https://docs.langchain.com/langsmith/custom-auth>
- <https://better-auth.com/docs/guides/create-a-db-adapter>
- <https://docs.litellm.ai/docs/proxy/call_hooks>
- <https://docs.litellm.ai/docs/proxy/custom_auth>
- <https://liveblocks.io/docs/authentication/access-token>
- <https://github.com/cloudflare/partykit/blob/main/packages/partyserver/README.md>
