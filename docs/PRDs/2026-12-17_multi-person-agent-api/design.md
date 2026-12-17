# Design: multi-person agent API

> Companion to [`prd.md`](prd.md), written 2026-12-17. The wire shapes, the
> self-host ports and the repository map, at the level needed to build
> against. Field names here are the proposal; the contract that ships is the
> schema in the server package. Nothing here has been run.

## Conventions

- **Base path** `/v1`. One version, no date pinning, as at OpenRouter.
- **Auth** `Authorization: Bearer <key>`. Every request comes from the
  developer's backend.
- **Errors** use the OpenAI envelope, so existing clients parse them:

  ```json
  {"error": {"type": "invalid_request_error", "code": "unsupported_tool_type",
             "param": "tools[1].type",
             "message": "tools[1].type: only \"function\" is accepted here. Use a session for MCP tools."}}
  ```

  `param` is the path of the rejected field. The message never repeats a
  rejected value.

  | Status | `code` examples |
  | --- | --- |
  | 400 | `invalid_field`, `unsupported_tool_type`, `stateless_only`, `approval_not_supported`, `unknown_participant`, `tool_definition_conflict` |
  | 401 | `invalid_api_key` |
  | 402 | `insufficient_credits` |
  | 404 | `session_not_found` |
  | 409 | `participant_removed` |
  | 429 | `rate_limited` (upstream's, passed through) |
  | 502 | `upstream_error`, with the upstream's own code |

- **Ids** Rally mints `resp_`, `sess_`, `turn_`, `evt_`, `msg_`, `fc_` and
  `nr_` ids. A participant id is the developer's own string, unique within
  one conversation, and opaque to Rally.
- **Unknown fields** on a Responses request are passed to the upstream when
  they shape the model call (`reasoning`, `temperature`, `text`, `provider`,
  `models`) and rejected by name otherwise.

## Shared objects

### Participant

```json
{"id": "p_maya",
 "name": "Maya",
 "instructions": "Keep answers short.",
 "tools": [ ... ],
 "metadata": {"plan": "pro"}}
```

| Field | Required | Notes |
| --- | --- | --- |
| `id` | yes | The developer's id for this person. |
| `name` | yes | Shown to the model and to the decision model. |
| `instructions` | no | This person's own instructions. Delivered inside their messages; applied to their requests only. |
| `tools` | no | Personal tools. Same shapes as the agent's `tools`. |
| `metadata` | no | Returned as given. Never shown to the model. |

### Tool

```json
{"type": "function", "name": "run_sql", "description": "...",
 "parameters": {"type": "object", "properties": {"query": {"type": "string"}},
                "required": ["query"]}}

{"type": "mcp", "server_label": "linear", "server_url": "https://mcp.linear.app/mcp",
 "authorization": "<access token>", "headers": {"X-Tenant": "acme"},
 "allowed_tools": ["list_issues", "create_issue"]}

{"type": "rally:code"}
```

- `function` is accepted in both shapes. `mcp` and `rally:code` are accepted
  in sessions only.
- The same function `name` may appear on several participants and on the
  agent. Its definition must be identical each time, or the request is a 400
  (`tool_definition_conflict`).
- The same `server_label` may appear on several participants and on the
  agent. Its `server_url` must be identical each time. `authorization`,
  `headers` and `allowed_tools` are each owner's own.
- `require_approval` on an `mcp` tool: absent or `"never"` is accepted;
  anything else is a 400 (`approval_not_supported`).
- When a tool is listed both on the agent and on the acting participant, the
  participant's entry is used for that turn.

### Addressing

Request side:

```json
{"mode": "auto", "model": "typesafe/jev-1.13", "agent_name": "Atlas"}
```

| Field | Default | Notes |
| --- | --- | --- |
| `mode` | `auto` with two or more participants, else `always` | `auto` asks the decision model. `always` replies. `never` does not. |
| `model` | the deployment's default decision model | Any OpenRouter model whose output modality is decisions. |
| `agent_name` | none | What people call the agent, so "Atlas, pull the numbers" reads as addressed. |

Result side, on a response and on a turn:

```json
{"decision": "people", "source": "model", "model": "typesafe/jev-1.13"}
```

| `decision` | Meaning | Agent replies |
| --- | --- | --- |
| `agent` | The agent should act. | yes |
| `both` | The agent and a person each have something to do. | yes |
| `people` | For people, or conversational only. | no |
| `unclear` | The intended actor cannot be told. | only when the item before the message is the agent's own output |

`source` is `model`, `forced` (mode `always` or `never`), or `fallback` (the
decision model failed and Rally replied). These four decisions are the
harness's existing contract (`rally_should_act`, `people_only`,
`rally_and_people_should_act`, `no_clear_request`) under names that do not
mention Rally.

### Item additions

Every item is a Responses item. Rally adds:

| Item | Addition |
| --- | --- |
| `message` with `role: "user"` | `author`: a participant id, or absent for a message from the developer's system. |
| `function_call`, `mcp_call`, `rally:code_call` | `on_behalf_of`: the acting participant's id, or `null`. |
| `mcp_call` | `credential`: `"participant"` or `"shared"`, the entry whose token the call used. |
| new: `rally:no_reply` | `{"type": "rally:no_reply", "id": "nr_...", "reason": "people" \| "unclear" \| "forced"}`. Round-trips as input. |
| new: `rally:code_call` | `{"type": "rally:code_call", "id", "code", "output", "status", "on_behalf_of"}`. The calls a program made follow it as `mcp_call` items with `parent_id`. |

### Usage

```json
{"input_tokens": 1840, "output_tokens": 212, "total_tokens": 2052,
 "cost": 0.004131,
 "cost_details": {"upstream_inference_cost": 0.004101, "addressing_cost": 0.00003},
 "participant": "p_maya"}
```

`cost` is provider cost in US dollars, as OpenRouter reports it. It is the
amount debited from credits on the hosted platform.

## Stateless: `POST /v1/responses`

### Request

```json
{"model": "openai/gpt-4o-mini",
 "instructions": "You help this team plan releases.",
 "participants": [
   {"id": "p_maya", "name": "Maya",
    "tools": [{"type": "function", "name": "run_sql", "description": "Query the warehouse as the caller.",
               "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}}]},
   {"id": "p_theo", "name": "Theo"}],
 "tools": [{"type": "function", "name": "search_docs", "description": "...", "parameters": {"type": "object", "properties": {}}}],
 "addressing": {"mode": "auto", "agent_name": "Atlas"},
 "input": [
   {"type": "message", "role": "user", "author": "p_theo", "content": "Maya, are the Q3 numbers in?"},
   {"type": "rally:no_reply", "id": "nr_01", "reason": "people"},
   {"type": "message", "role": "user", "author": "p_maya", "content": "Atlas, pull Q3 revenue by region."}],
 "stream": false}
```

From the OpenAI SDK the Rally fields go in `extra_body`.

### How a request is handled

1. Validate. Every `author` must be in `participants` (`unknown_participant`).
2. Take the user messages after the last output item in `input` (an assistant
   message, a function call or output, or a `rally:no_reply`). These are the
   trailing messages.
3. If the last item is a `function_call_output`, this is a continuation: skip
   addressing and keep the acting participant of the newest user message.
4. Otherwise decide addressing for the trailing messages, in one Decisions
   call with one question per message.
5. If none is for the agent, return `rally:no_reply`.
6. The acting participant is the author of the newest trailing message that
   is for the agent.
7. Build the model input: the roster, each human message with its author
   trailer, a room marker on messages followed by `rally:no_reply`, the
   acting participant's `instructions` inside their message, and the union of
   all tools.
8. Run the loop. A call to a personal tool whose owner is not the acting
   participant is answered inside the request with the refusal, and the loop
   continues. The first call the developer must run ends the request.

### Response

```json
{"id": "resp_01", "object": "response", "status": "completed", "model": "openai/gpt-4o-mini",
 "output": [
   {"type": "function_call", "id": "fc_01", "call_id": "call_1", "name": "run_sql",
    "arguments": "{\"query\":\"select region, sum(revenue) ...\"}",
    "on_behalf_of": "p_maya", "status": "completed"}],
 "addressing": {"decision": "agent", "source": "model", "model": "typesafe/jev-1.13"},
 "usage": {"input_tokens": 1840, "output_tokens": 61, "total_tokens": 1901, "cost": 0.0031,
           "cost_details": {"upstream_inference_cost": 0.00307, "addressing_cost": 0.00003},
           "participant": "p_maya"}}
```

A refused personal call appears in `output` as its `function_call` and a
`function_call_output` holding the refusal, so the developer's transcript
shows what happened, followed by the model's message to the room.

### Streaming

The OpenAI Responses events, unchanged. One Rally event, sent after
`response.created` when addressing was decided:

```
event: rally:addressing.decided
data: {"type":"rally:addressing.decided","sequence_number":1,"addressing":{"decision":"people","source":"model"}}
```

A client that ignores unknown event types loses nothing: the same fact is on
the final response.

## Stateful: sessions

### The session object

```json
{"id": "sess_01", "object": "session", "status": "idle",
 "agent": {"model": "openai/gpt-4o-mini",
           "instructions": "You help this team plan releases.",
           "tools": [{"type": "mcp", "server_label": "docs", "server_url": "https://mcp.example.com/mcp"},
                     {"type": "rally:code"}],
           "addressing": {"mode": "auto", "agent_name": "Atlas"}},
 "participants": [{"id": "p_maya", "name": "Maya",
                   "tools": [{"type": "mcp", "server_label": "linear", "server_url": "https://mcp.linear.app/mcp"}]},
                  {"id": "p_theo", "name": "Theo"}],
 "budget": {"limit": 5.00, "used": 0.42},
 "usage": {"cost": 0.42, "by_participant": {"p_maya": 0.31, "p_theo": 0.11}},
 "last_sequence": 57,
 "metadata": {},
 "created_at": 1797465819}
```

`authorization` and `headers` are write-only. A read shows that a tool
exists, never its token.

`POST /v1/sessions` also accepts `items`, a Responses item list that seeds
the transcript. Seeded items are stored with `imported: true`.

### Events a developer sends

`POST /v1/sessions/{id}/events` with `{"events": [...]}`. Each event may
carry a client `id`; a repeated `id` is accepted and appended once.

| Type | Fields | Effect |
| --- | --- | --- |
| `session.input.message` | `author?`, `content`, `reply?` (`auto`, `always`, `never`), `delivery?` (`queue`, `steer`) | Appends a human message, decides addressing, starts or queues a turn. |
| `session.input.tool_result` | `call_id`, `output`, `is_error?` | Answers a function call. The waiting turn continues. |
| `session.input.respond` | `message_id?` | Starts a turn now over the transcript as it stands, acting for the author of that message (default: the newest human message). The late override after a `rally:no_reply`. |
| `session.input.cancel` | `turn_id?` | Stops the running turn, or the named one. |

`content` is a string or Responses content parts, passed to the model
unchanged.

### Events a developer receives

Every stored event has `id`, `sequence`, `type` and `created_at`.

| Type | Carries |
| --- | --- |
| `session.item.added`, `session.item.done` | A Responses item and `turn_id`, which is null for a human message and for `rally:no_reply`. |
| `session.turn.created` | `turn_id`, `on_behalf_of`, `message_id`, `addressing`, `queued_behind?` |
| `session.turn.output_text.delta` | `turn_id`, `item_id`, `delta`. Live only; not stored. |
| `session.turn.completed`, `.failed`, `.cancelled` | `turn_id`, `usage`, and for a failure the reason code |
| `session.idle`, `session.in_progress`, `session.requires_action`, `session.budget_reached`, `session.failed` | The session's status; `requires_action` lists the waiting `call_id`s |
| `session.participant.joined`, `.updated`, `.left` | The participant, without secrets |
| `session.credential.rejected` | `participant_id` or null for shared, `server_label` |
| `session.message.requeued` | `message_id`, when a steer from someone other than the acting participant was queued instead |

### A function call, start to finish

```
> POST /events  {"events":[{"type":"session.input.message","author":"p_maya","content":"Atlas, pull Q3 revenue."}]}
< session.item.added     message (author p_maya)
< session.turn.created   turn_01, on_behalf_of p_maya
< session.item.done      function_call call_1 run_sql, on_behalf_of p_maya
< session.requires_action  call_ids [call_1]

> POST /events  {"events":[{"type":"session.input.message","author":"p_theo","content":"Maya, lunch after this?"}]}
< session.item.added     message (author p_theo)
< session.item.done      rally:no_reply

> POST /events  {"events":[{"type":"session.input.tool_result","call_id":"call_1","output":"[...]"}]}
< session.in_progress
< session.item.done      function_call_output call_1
< session.turn.output_text.delta ...
< session.item.done      message (assistant)
< session.turn.completed turn_01, usage
< session.idle
```

A pending call is never sent twice. After a crash the same `call_id` is
still pending and still listed on `session.requires_action`.

### MCP calls and tokens

- Rally lists a server's tools once per credential and caches the list for
  the life of that credential. The model's catalogue for a server is the
  union across owners.
- A call resolves its credential in this order: the acting participant's
  entry for that `server_label`, else the agent's entry, else refusal
  (`tool_belongs_to_another_participant`, or `tool_needs_a_participant` when
  no one is acting). It never uses another participant's entry.
- A 401 or 403 from the server refuses the call with `credential_rejected`
  and emits `session.credential.rejected`. The next call with a replaced
  token proceeds.
- `PUT .../participants/{id}` replaces that participant's tools and tokens as
  a whole. A running turn keeps the tool list it began with, but reads the
  token at call time, so a refreshed token takes effect at once.
- Removing a participant deletes their tokens at once. A running turn that
  acts for them is cancelled. Their messages stay in the transcript.

### Ordering

One `sequence` per session orders everything a developer sees. A human
message takes its sequence when it is accepted, including while a turn runs.
The model reads a people-only message that arrived mid-turn at its next turn,
in its place. The two orderings the conversation object keeps today (one for
people, one for the model) stay internal.

## Self-hosting

### The factory

```ts
import { createRallyServer, staticKeys } from "@rally/server";

const rally = createRallyServer({
  authenticate: staticKeys((env) => env.RALLY_API_KEYS),
  upstream: (env) => ({ baseUrl: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY }),

  // optional
  secrets: mySecretStore,
  usage: { record: async (event, env) => env.USAGE_QUEUE.send(event) },
  onCommitted: async (events, ctx, env) => { /* copy to Postgres through Hyperdrive */ },
  beforeToolCall: async (call) => undefined,
});

export const Session = rally.Session;
export default rally.worker;
```

A Durable Object's constructor is fixed at `(ctx, env)`, so configuration
reaches the class through the factory's closure, and anything that needs a
binding is a function of `env`. This is the pattern Sentry's
`instrumentDurableObjectWithSentry((env) => options, Base)` documents.

### The ports

| Port | Shape | Default | Hosted adapter |
| --- | --- | --- | --- |
| `authenticate` | `(request, env) => {accountId, keyId} \| null` | none; required. `staticKeys` reads a list from a secret. | Key hash lookup in D1. |
| `upstream` | `(env) => {baseUrl, apiKey, decisionModel?}` | none; required | Juno's OpenRouter key. |
| `secrets` | `{get(ref), put(ref, value), delete(ref)}` | AES-GCM in the session's own SQLite, key from `env`. | The default. |
| `usage` | `{record(event, env)}` | Structured log line. | Debit the credit ledger; refuse at zero. |
| `onCommitted` | `(events, ctx, env) => Promise<void>` | none | none |
| `beforeToolCall` | `(call) => void \| {arguments} \| {refuse: {code, message}}` | none | none |

Rules the ports keep:

- **`onCommitted` is a mirror.** It runs after the events are durable, in
  `sequence` order per session. A throw is logged and the same events are
  offered again with the next batch, from a cursor the session keeps. It
  cannot fail or delay a write.
- **`usage.record` may refuse.** A returned `{refuse: "insufficient_credits"}`
  stops the turn the way a budget does. This is the only port on the path of
  a model call, and the hosted platform needs it there.
- **`beforeToolCall` is policy.** It can rewrite arguments or refuse with a
  code and a sentence for the model. It cannot pause.
- **No other hook exists until someone needs one.** The seven hook points
  common to comparable servers are listed in
  [research](research.md#patterns); this version ships the ones the hosted
  platform or the PRD's goals use.

### What a deployment needs

| Need | Stateless only | With sessions | With Code Mode |
| --- | --- | --- | --- |
| A Worker | yes | yes | yes |
| The `Session` Durable Object class | no | yes | yes |
| A Worker Loader binding | no | no | yes |
| D1, KV, R2, Queues | no | no | no |

### Upgrades

- Server logic lives in the package. The template is the entry file above
  and a Wrangler file. An upgrade is a package update and a deploy.
- The class is exported as `Session` and that name is permanent: on
  Cloudflare a rename needs a tombstone and three deploys.
- The template declares the class with the `exports` map, not `migrations`.
  A class the package adds later is a one-line edit in each self-hoster's
  Wrangler file, so the package adds classes rarely and says so in its
  release notes.
- The session's SQLite schema migrates itself on wake, as the conversation
  object does today.
- The server is not built on Cloudflare's `Agent` class. `agents` is before
  1.0, its lifecycle owns `fetch` and the object's single alarm, and the
  conversation object needs both.
- The port interfaces are the public contract. A change to one is a major
  version.

## The repository afterwards

Proposed layout. The clearing change lists each path it removes.

| Path | Licence | Holds |
| --- | --- | --- |
| `packages/bind` | MIT | The loop kernel, as now. |
| `packages/contracts` | open question 7 in the PRD | The wire schemas and the OpenAPI document generated from them. |
| `packages/server` | AGPL or commercial | `createRallyServer`: the Responses route, the `Session` object, the ports, the MCP client, addressing, Code Mode, metering. |
| `apps/self-host` | AGPL or commercial | The template: entry file and Wrangler file. |
| `apps/platform` | AGPL or commercial | The hosted Worker: accounts, keys, credit ledger, Stripe webhook, console API. |
| `apps/console` | AGPL or commercial | The hosted console. |
| `apps/site` | AGPL or commercial | The public site and API documentation. |

### What stays, reshaped

| From | Becomes |
| --- | --- |
| `packages/bind` | Unchanged. Relicensed MIT. |
| `packages/agent-harness`: `runHarnessWithBind`, `RunHarnessInput`, the OpenRouter Responses client, the addressing question and cascade | The core of `packages/server`. Rally's own prompts and plugins come out. The JEV client is pointed at OpenRouter's Decisions route. |
| `apps/api/src/services/workstream-participant-model-message.ts`: the speaker trailer and `withoutForgedAttribution` | How an author reaches the model. |
| `apps/api/src/durable-objects/agent-loop-do.ts` and `ordered-transcript-sqlite/` | The `Session` object: the lease, the alarm, crash recovery, tool receipts, the stream checkpoint, the queue with one activation per message. |
| The hosted-MCP pass-through in `packages/connectors` (discovery, tool listing, calls) | The MCP client. Dynamic client registration, PKCE and refresh come out: the developer supplies the token. |
| `refusingTool` and `TOOL_REFUSALS` (`apps/api/src/services/tool-refusal.ts`) | The refusal contract in the PRD's Agent behavior section. |
| `apps/api/src/services/code-mode/` | Code Mode, minus saved Sidekick tools. |
| `apps/api/src/services/usage-metering.ts` (`emitInferenceUsage`, one idempotent event per model call in micro-US-dollars) | The `usage` port's event and the hosted ledger's input. |
| The Stripe webhook handling | Credit purchases. Plans, subscriptions and overage go. |
| Context compaction | Kept for sessions. |

### What goes

`apps/desktop`, `apps/browser`, `apps/mobile`, `apps/mcp`,
`apps/engineering-mcp`, `apps/release-retention`; `packages/ui`,
`packages/electron-network`, `packages/skills`, `packages/prompts` (except
what the server takes), `packages/db` (replaced by the platform's small
schema), the first-party adapters in `packages/connectors`; `plugins/`,
`canvas-seeds/`, `patches/` that serve removed packages; in `apps/api`, the
routes, artifacts, documents, terminal, telemetry, pricing, crash and
provider bridge Workers, the regional split, Canvases, Sidekicks, schedules,
memory, sandboxes and elicitation; the lakehouse configuration in `config/`;
and every document in `docs/` whose subsystem is gone. `docs/README.md` is
rewritten to index what remains.

`apps/engineering-mcp` is how the team inspects production today. It goes
with the data it inspects; an operator tool for the hosted platform is a
later change.

### Taken from history

| From ([research](research.md#deleted-or-reduced-ranked-by-value-to-the-api)) | Use |
| --- | --- |
| Represented send (Sideline) | Its rule is now the trust model: the represented person is the author, the key that acted is the audit record, access is checked as the represented person. |
| Prepared conversations (session import) | `items` on session creation, stored as imported and never claimed as run. |
| External conversation bindings | Not in this version. The design for mapping a third party's room id to a session when a developer asks for it. |
| Breakouts | Not in this version. The design for a fork endpoint. |
| The three storage designs of 2026-08-15 | Read before anyone reopens decision 12. |
