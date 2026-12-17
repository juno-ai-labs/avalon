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
  | 400 | `invalid_field`, `unsupported_field`, `unsupported_tool_type`, `stateless_only`, `approval_not_supported`, `unknown_participant`, `tool_definition_conflict`, `unreadable_compaction`, `upstream_rejected` (the upstream answered 400, 404, 413 or 422) |
  | 401 | `invalid_api_key` |
  | 402 | `insufficient_credits` |
  | 404 | `session_not_found`, `sessions_not_configured` |
  | 409 | `participant_removed` |
  | 429 | `rate_limited` (upstream's, passed through) |
  | 502 | `upstream_error`, with the upstream's own code (any other upstream failure, including its 401, 402, 403 and 5xx) |

  An upstream failure names the upstream's code in Rally's own message, for
  example `The upstream failed (server_error).` or `The upstream rejected the
  request (HTTP 400, invalid_model). Check the model and the fields sent to
  it.` A rejection is a 400 so that a client does not retry a request that
  cannot succeed. The code is the upstream's only when it is code-shaped
  (letters, digits, `_`, `:`, `.`, `-`, at most 120 characters); otherwise
  Rally names it `http_<status>`. The upstream's own message
  is its data: it goes nowhere. The server logs the status and code
  (`rally_upstream_error`), never the prose, which may quote the request. A streamed request's 200 waits
  for the upstream to accept the call, at its response headers (founder
  decision, 2026-12-17), so an upstream that refuses the call keeps its
  status (a 429 stays a 429) instead of becoming a stream error; a call it
  accepted that then fails, even at its first event, ends the stream with
  `response.failed`.

- **Ids** Rally mints `resp_`, `sess_`, `turn_`, `evt_`, `msg_`, `fc_` and
  `nr_` ids. A participant id is the developer's own string, unique within
  one conversation, and opaque to Rally.
- **Other request fields** Rally checks only the fields it defines or
  refuses. Every other field of a Responses or OpenRouter request goes to
  the upstream unchanged, and the upstream decides whether it is valid:
  `tool_choice`, `max_output_tokens`, `parallel_tool_calls`, `top_p`,
  `temperature`, `reasoning`, `text`, `include`, `metadata`,
  `prompt_cache_key`, `provider`, `models` and the rest. `store: false` and
  a null `previous_response_id` are accepted. Refused by name: `store: true`
  and a non-null `previous_response_id` (`stateless_only`), a tool that is
  not a function (`unsupported_tool_type`), and `context_management`
  (`unsupported_field`, with a message that points to
  `POST /v1/responses/compact`).
- **Models** `model` is any OpenRouter model id, passed through unchecked. A
  model that cannot do what the request asks fails with the upstream's code
  as a 502.
- **Sizes** No cap on the roster, the request body or the tool list in this
  version. The upstream's context limit and the runtime's body limit are the
  only bounds.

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
- `allowed_tools` is a list of tool names or `{"tool_names": [...]}`.
  OpenAI's `read_only` filter is a 400 (`invalid_field`, `param` ending
  `allowed_tools.read_only`): Rally reads no tool annotations, and ignoring
  it would show the model every tool on the server.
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
| `compaction` | The Open Responses item, `{"type": "compaction", "id": "cmp_...", "encrypted_content": "..."}`, made by `POST /v1/responses/compact`. Rally reads back only its own. |
| new: `rally:no_reply` | `{"type": "rally:no_reply", "id": "nr_...", "reason": "people" \| "unclear" \| "forced" \| "budget_reached" \| "insufficient_credits"}`. The last two come from sessions only, with `message_id`. `NoReplyReasonSchema` in `@rally/contracts` is the list. Round-trips as input. |
| new: `rally:refused_call` | `{"type": "rally:refused_call", "id": "rc_...", "call_id", "name", "arguments", "on_behalf_of", "code"}`. A call Rally answered itself with a refusal. It is not a `function_call`, so a client loop never runs it. Round-trips as input, and Rally gives it back to the model as the call and its refusal. |
| new: `rally:code_call` | `{"type": "rally:code_call", "id", "code", "output", "status", "on_behalf_of"}`. The calls a program made follow it as `mcp_call` and `function_call` items with `parent_id`. |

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
   addressing. The acting participant is the `on_behalf_of` of the
   `function_call` item that output answers, which Rally set when it
   returned the call. It is not worked out again from the messages: a person
   may have spoken to the room since, and the turn is not theirs. When the
   request has `participants`, a `function_call` item being continued must
   carry `on_behalf_of`, a participant id or `null`; without it the request
   is a 400 (`invalid_field`) naming the item. So is a continuation whose
   calls name different participants: one turn acts for one person.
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

A refused personal call appears in `output` as one `rally:refused_call`
item, followed by the model's message to the room. It is never a
`function_call` item and never a `response.function_call_arguments` stream
event, so an ordinary Responses tool loop, which runs every `function_call`
it gets, cannot run it. The developer keeps the item in their transcript, and
on the next request the model sees that it already tried. The same item is
used in sessions.

### Streaming

The OpenAI Responses events, unchanged, and no event of Rally's own: the
OpenAI SDK's stream helper throws on an event type it does not know.
`addressing` is a field of the response object, so it is on
`response.created` and every later event that carries the response:

```
event: response.created
data: {"type":"response.created","sequence_number":0,"response":{"id":"resp_01","status":"in_progress","addressing":{"decision":"agent","source":"model"},...}}
```

A function call's `response.output_item.added` carries `arguments: ""`;
the arguments arrive in the `response.function_call_arguments` events that
follow, as OpenAI sends them.

## Stateless: `POST /v1/responses/compact`

The Open Responses endpoint, with `participants` added. OpenRouter serves no
compact endpoint, so Rally writes the summary with one call to the named
model.

### Request

```json
{"model": "openai/gpt-4o-mini",
 "instructions": "You help this team plan releases.",
 "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
 "input": [ ...the transcript so far... ]}
```

| Field | Required | Notes |
| --- | --- | --- |
| `model` | yes | Writes the summary. Any OpenRouter model id. |
| `input` | no | The items to compact. May already hold a `compaction` item of Rally's. |
| `instructions` | no | The agent's instructions, so the summary keeps what they make relevant. |
| `participants` | no | The roster. Every `author` in `input` must be in it. |
| `prompt_cache_key` | no | Passed to the upstream. |
| `previous_response_id` | no | Rejected (`stateless_only`). |

### How a request is handled

1. Split `input` at the last output item (an assistant message, a function
   call output, a `rally:no_reply` or a `compaction`). Items after it are the
   tail: user messages no turn has answered. A `function_call` with no
   output joins the tail.
2. Ask the model to summarize everything before the tail. The instructions
   are Rally's own and require: each request and decision under the name and
   id of the person who made it, which exchanges were between people and not
   for the agent, each tool call with the participant it acted for and its
   outcome, and anything still owed to someone.
3. Return one `compaction` item, then the tail unchanged.

### Response

```json
{"id": "cmp_resp_01", "object": "response.compaction", "created_at": 1797465819,
 "output": [
   {"type": "compaction", "id": "cmp_01", "encrypted_content": "rally1.eyJ..."},
   {"type": "message", "role": "user", "author": "p_theo", "content": "Atlas, what is left for Friday?"}],
 "usage": {"input_tokens": 18400, "output_tokens": 610, "total_tokens": 19010, "cost": 0.0033,
           "cost_details": {"upstream_inference_cost": 0.0033, "addressing_cost": 0}}}
```

- `encrypted_content` is a version prefix and the encoded summary. It is
  opaque by convention and not secret: the developer already holds the
  transcript it was made from.
- On a later `POST /v1/responses`, Rally decodes the item and gives the
  model the summary as the record of the conversation so far. A `compaction`
  item Rally did not make, for example one from OpenAI, is a 400
  (`unreadable_compaction`) naming its index.
- A `compaction` item counts as an output item when Rally looks for the
  trailing messages, so the acting participant is found the same way.
- Sessions compact by the same summary writer and never show the item to
  the developer. A session compacts when `compactAt` (a share of the model's
  context window, in (0, 1]) is set and a turn that answered made a last model
  call whose input and output tokens exceed that share of the window, as
  OpenRouter's catalog gives it. The check runs after the turn's release,
  under `waitUntil`, so neither the turn's end nor the next queued turn waits
  for it; with no lease left, the write is fenced by the latest compaction
  the summary's read saw. `compactAt` ships unset, so nothing compacts until the
  team sets it. The tail also keeps a message a queued turn will answer and
  each function call with its output.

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
| `session.input.tool_result` | `call_id`, `output`, `is_error?` | Answers a function call. The waiting turn continues. Refused if it arrives more than 60 seconds after the call was emitted, or for a call that is no longer waiting. |
| `session.input.respond` | `message_id?` | Starts a turn now over the transcript as it stands, acting for the author of that message (default: the newest human message). The late override after a `rally:no_reply`. |
| `session.input.cancel` | `turn_id?` | Stops the running turn, or the named one. |

`content` is a string or Responses content parts, passed to the model
unchanged.

### Events a developer receives

Every stored event has `id`, `sequence`, `type` and `created_at`.

| Type | Carries |
| --- | --- |
| `session.item.done` | A Responses item and `turn_id`, which is null for a human message and for `rally:no_reply`. Stored. |
| `session.item.added` | The same, when an agent item starts. Sent only on the request that runs the turn; not stored, because the item's `done` event carries all of it. An `mcp_call` is added as its call is sent, after authorization and `beforeToolCall`, with `status: "in_progress"` and `output` and `error` null; its `done` follows when it is answered. |
| `session.turn.queued` | `turn_id`, `on_behalf_of`, `message_id`, `behind` (the turn it waits for: the turn holding the session, else the queued turn ahead of it; null when there is neither, as when the queue is held) |
| `session.turn.created` | `turn_id`, `on_behalf_of`, `message_id`, `addressing`. Emitted when the turn starts running. |
| `session.turn.output_text.delta` | `turn_id`, `item_id`, `delta`. Sent only on the request that runs the turn; not stored. |
| `session.turn.completed`, `.failed`, `.cancelled`, `.interrupted` | `turn_id`, `usage`, a reason code for a failure, and for an interruption the `call_id`s whose outcome is unknown |
| `session.idle`, `session.in_progress`, `session.requires_action`, `session.budget_reached`, `session.failed` | The session's status; `requires_action` lists the waiting `call_id`s, each with `expires_at` |
| `session.tool_result.rejected` | `call_id`, `reason` (`overtime` or `not_waiting`) |
| `session.participant.joined`, `.updated`, `.left` | The participant, without secrets |
| `session.credential.rejected` | `participant_id` or null for shared, `server_label` |
| `session.message.requeued` | `message_id`, when a steer could not join a running turn for its author (another participant's turn ran, or none did when the store wrote it), or arrived after that turn's last read; the message is queued as its own turn |

### How a session request runs

There is no per-session process. Each request is handled by a stateless
`fetch` call against the store.

1. **Load.** One read returns the session, its participants, the transcript
   since the last compaction, any turn in flight and any pending calls.
2. **Repair.** Work out, without writing, what time has settled. If the turn
   holding the session is running and its lease has expired, it is
   `interrupted`, with its unsettled tool receipts named. A turn that is
   waiting on the developer has no lease and is never interrupted this way.
   On an events request, a waiting function call emitted more than 60
   seconds ago, by the store's clock, is answered with
   `tool_result_not_received`.
3. **Decide.** Ask the decision model about the request's messages, one
   question per message in one call. A message with `reply` of `always` or
   `never` asks nothing. Nothing is stored yet.
4. **Write.** One transaction stores the repair, the request's events and
   the decisions, and for each message for the agent creates its turn. Then,
   in the same transaction, the session goes to whichever turn is next: the
   waiting turn if repair or this request answered its last call, else the
   oldest queued turn if repair ended the holder, else the new turn if no
   turn holds the session. A session is held by a running turn with a live
   lease, and by a waiting turn with no lease at all. A turn that does not
   get the session is stored as `queued` and the request emits
   `session.turn.queued`. If the request holds no turn after this write, it
   returns its events and ends. So a turn costs one read and one write
   before the conversation model is called.
5. **Run.** The holder runs the loop, appending each finished item and
   streaming deltas to its caller. It renews the lease on a timer (proposed:
   a 30 second lease renewed every 5 seconds; PRD open question 2). Each
   append and each renewal returns what others wrote meanwhile, which is how
   the loop sees a steer, a cancel, and people-only messages.
   Whether a message steers is decided by the store under the session's
   lock, not from the request's load. A turn that ends tells the store the
   last sequence it read; a steer stored after it is queued as its own turn,
   unless the turn was cancelled (a cancel, or its author leaving, stops the
   steer too). A turn interrupted in step 2 queues its author's steers
   stored after its last recorded read the same way: each renewal records
   the sequence through which the turn gave steers to the model, and a
   grant records the write that granted it, because a steer can join a
   turn whose request is already gone, and a turn stores its own events
   without reading the steers before them.
6. **Hand over or drain.** When the turn ends, one transaction releases the
   lease, unless a turn is queued; then the holder keeps the lease and runs
   that turn too, on the same response. A turn released after its caller
   left, or out of credit, hands over nothing: the queue is held, and the
   next events request, whatever it carries, starts its oldest turn in its
   step 4 write, as does a session update or a participant removal that
   leaves the session free.
7. **Wait on the developer.** A function call ends the request with the turn
   in `requires_action`. In the same transaction the lease is cleared and
   the turn stays the session's holder, so nothing is running, nothing
   expires, and no other turn can start. The events request that answers
   the last waiting call, with a result or by finding it overtime, gives the
   turn a new lease in its step 4 write and resumes it at step 5, whatever
   else that request carries. A waiting turn that is cancelled, or whose
   author leaves, answers each call it handed out with a `turn_cancelled`
   refusal in the same write, because the model reads every call on every
   later turn and an upstream refuses a call with no output.

A message is accepted when the step 4 write commits, and takes its sequence
then. A message and its turn are stored together, so an accepted message for
the agent always has a turn, running or queued, and turns queue in the order
of their messages' sequences. A request dropped before step 4 stored nothing
and acknowledged nothing; the client sends it again with the same client
event id. Rejected: storing the message before asking the decision model, so
others see it a decision sooner. It costs a second write, and a request
dropped between the two writes leaves an accepted message with no turn, or
lets a later message's turn start first.

The lease carries a token. An append made with a token that is no longer
current writes nothing, so a holder that lost its lease cannot write after
its successor has started.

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

If the result had come more than 60 seconds after `call_1` was emitted:

```
> POST /events  {"events":[{"type":"session.input.tool_result","call_id":"call_1","output":"[...]"}]}
< session.tool_result.rejected  call_1, reason overtime
< session.in_progress
< session.item.done      function_call_output call_1 (tool_result_not_received)
< session.item.done      message (assistant): "I could not confirm the Q3 pull. Its outcome is unknown."
< session.turn.completed turn_01, usage
< session.idle
```

Nothing runs between requests, so an overtime call is closed by the first
events request after its 60 seconds, whatever that request carries. Until
then the session reads `requires_action`.

Each of the three requests receives only the events shown under it. A
pending call is never sent twice: it is a row in the store, and after any
failure the same `call_id` is still pending and still listed on
`session.requires_action`.

### A program that calls function tools

`code_execute` runs the model's program in an isolate with no network. Its
one capability is a gateway that makes the turn's tool calls.

1. An MCP call goes out at once and its receipt is settled.
2. A function call has no answer in this request. The gateway records it as
   pending and does not resolve it.
3. When the program has nothing left to run but pending function calls, and
   its MCP calls in flight have settled, the gateway ends the run and emits
   every pending call as a `function_call` item with the program's
   `rally:code_call` id as `parent_id`. The turn becomes `requires_action`.
4. The developer posts one `session.input.tool_result` per call, in one
   request or several. The turn resumes when every pending call has one. A
   call that runs past 60 seconds is answered to the program with
   `tool_result_not_received`, as a direct call is to the model.
5. The program runs again from the top. A call is matched to its receipt by
   its position in the program and a hash of its input: a settled MCP call
   returns its recorded result without a second request to the server, and a
   function call returns the posted result.
6. Steps 1 to 5 repeat until the program returns. Only its return value goes
   to the model.

A program whose calls differ between runs is halted, as today. The pre-run
check already refuses `Date.now()`, `Math.random()` and similar in a program
that writes; here it covers every program that calls a function tool.

### MCP calls and tokens

- Rally lists a server's tools when an entry is set or replaced (a create,
  a participant's join or update), after the response, and keeps the list on
  that entry's row in the store, so turns get it in the one load. An entry
  still without a list is listed by the next turn's request from its load
  on, beside the addressing decision. If the listing fails, the turn runs without
  that server's tools and the listing is tried again at the next turn. The
  model's catalogue for a server is the union across owners.
- A call resolves its credential in this order: the acting participant's
  entry for that `server_label`, else the agent's entry, else refusal
  (`tool_belongs_to_another_participant`, or `tool_needs_a_participant` when
  no one is acting). It never uses another participant's entry.
- A call that fails before it is sent (the name does not resolve, the
  connection or its TLS is refused) is refused with `mcp_server_unreachable`
  and its receipt is settled as not run. A call that was sent and got no
  answer is refused with `mcp_call_outcome_unknown` and its receipt is
  settled as unknown. Only the first tells the model it may try again. One
  MCP request may take 30 seconds (founder decision, 2026-12-17); a listing
  past it leaves that server out of the turn, and a call past it is answered
  by the same two codes.
- A step's tool calls run together, each authorized, checked by
  `beforeToolCall` and receipted on its own, and are stored in call order.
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
in its place. The order the model reads is derived from `sequence`; the
second ordering the conversation object keeps today is not exposed.

## Self-hosting

The open source server is the product (PRD key design decision 22). The
hosted platform is the entry file below with three of its ports filled by
Juno's adapters.

### The factory

On Cloudflare Workers, with Postgres behind Hyperdrive:

```ts
import { createRallyServer, staticKeys } from "@rally/server";
import { postgresStore } from "@rally/server/postgres";

const rally = createRallyServer({
  authenticate: staticKeys((env) => env.RALLY_API_KEYS),
  upstream: (env) => ({ baseUrl: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY }),
  store: (env) => postgresStore(env.HYPERDRIVE.connectionString),

  // optional
  usage: { record: async (event) => console.log(JSON.stringify(event)) },
  beforeToolCall: async (call) => undefined,
});

export default { fetch: rally.fetch };
```

On Node, Bun or Deno the same handler and the same store are served by
whatever serves `fetch` there:

```ts
const rally = createRallyServer({
  authenticate: staticKeys(() => process.env.RALLY_API_KEYS),
  upstream: () => ({ baseUrl: "https://openrouter.ai/api/v1", apiKey: process.env.OPENROUTER_API_KEY }),
  store: () => postgresStore(process.env.DATABASE_URL),
});

serve((request) => rally.fetch(request, process.env));
```

Anything that needs a binding or a secret is a function of `env`, so the
same configuration object works where `env` is a Worker's bindings and where
it is `process.env`.

### The ports

| Port | Shape | Default | Hosted adapter |
| --- | --- | --- | --- |
| `authenticate` | `(request, env) => {accountId, keyId} \| {refuse: {status, code}} \| null` | none; required. `staticKeys` reads a list from a secret. | One Postgres lookup returns the key's account and its balance; a zero balance refuses with 402 `insufficient_credits`. |
| `upstream` | `(env) => {baseUrl, apiKey, decisionModel?}` | none; required | Juno's OpenRouter key. |
| `store` | `(env) => SessionStore` | none. Without it the session routes answer 404 `sessions_not_configured` and the stateless endpoint works. | `postgresStore` through Hyperdrive. |
| `usage` | `{record(event, env)}` | Structured log line. | Debit the credit ledger; refuse at zero. |
| `beforeToolCall` | `(call) => void \| {arguments} \| {refuse: {code, message}}` | none | none |

Rules the ports keep:

- **`authenticate` may refuse a known key.** `null` is a 401. A returned
  `refuse` is sent as given, before any work. This is how the hosted
  platform answers 402 at a zero balance without a model call, in the same
  lookup that checks the key.
- **`usage.record` may refuse.** A returned `{refuse: "insufficient_credits"}`
  stops the turn the way a budget does. It runs after each model call, so it
  is what stops a turn that spends the last of a balance partway through.
  A refusal after the addressing decision stops the turn before its first
  model call. The call that finished the answer is recorded after the answer
  is sent (founder decision, 2026-12-17), so its refusal stops nothing.
- **Every model call is metered once.** That includes a call that failed
  after the upstream charged for it, and one whose caller went away: Rally
  reads the call to its end for its usage and starts no other. The request's
  `max_output_tokens` bounds that read.
- **`beforeToolCall` is policy.** It can rewrite arguments or refuse with a
  code and a sentence for the model. It cannot pause. One step's calls are
  checked at once, so it must not depend on their order.
- **Tokens are encrypted above the store.** The server encrypts with a key
  from `env` and the store holds ciphertext. There is no separate secrets
  port.
- **No other hook exists until someone needs one.** The seven hook points
  common to comparable servers are listed in
  [research](research.md#patterns); this version ships the ones the hosted
  platform or the PRD's goals use.

### The store

Proposed interface. The names are not settled; the guarantees are the
contract.

| Method | Does |
| --- | --- |
| `create(session)` | Inserts a session with its participants and seeded items. |
| `load(accountId, sessionId)` | Step 1 above, in one round trip. |
| `append(accountId, sessionId, events, {lease?, repair?, turns?})` | Step 4 above, or a running turn's append. One transaction applies the repair, assigns sequences, stores events, new turns and pending calls, and hands the session to the next turn as step 4 says, returning its lease token. Returns the new sequences and anything others appended since the caller last read. |
| `renewTurn(accountId, sessionId, lease)` | Extends the lease. Returns whether it is still held and whether a cancel was asked for. |
| `releaseTurn(accountId, sessionId, lease, {waiting?})` | Releases the session, or returns the next queued turn and keeps it. With `waiting`, clears the lease and leaves the turn as the holder. |
| `listEvents(accountId, sessionId, after, limit)` | The cursor read. |
| `update(accountId, sessionId, changes)`, `delete(accountId, sessionId)` | The agent, the budget, and removal with all credentials. |
| `putParticipant`, `removeParticipant` | The roster and each person's tools. Each takes `accountId` and `sessionId`. |
| `putCredential`, `getCredential`, `deleteCredentials` | Ciphertext by account, session, participant and server label. |

What every store must guarantee. The published test suite checks each one,
and a self-hoster runs it against a store of their own.

1. Sequences are unique and increasing within a session.
2. An append with a lease token that is no longer current writes nothing.
3. A client event id appended twice is stored once.
4. A turn is never lost between a release and a queueing: either the release
   sees the queued turn, or the request that queued it takes the lease.
   Queued turns run in the order of their messages' sequences.
5. At most one turn holds a session, running or waiting.
6. No read or write succeeds without the session's account id. Every method
   takes it.
7. A turn waiting on the developer holds the session with no lease: no other
   turn starts, and it is not marked interrupted however long it waits.
8. A message for the agent and its turn are stored in one transaction.

Rally ships one store, for Postgres, where each guarantee is one
transaction. From Workers it is reached through Hyperdrive, which keeps
pooled connections; elsewhere it uses a direct pool. Its cost to know is the
round trip from the server to the database's region, so the two are placed
together. D1 is not shipped (PRD key design decision 13). A self-hoster who
wants another database writes a store and runs the suite.

Each transaction locks the session's row in a statement of its own and reads
in the next. Under READ COMMITTED a statement's subqueries read from a
snapshot taken when it starts, so a statement that both locks and reads sees
the queue as it was before the lock was granted. The suite found this
(guarantees 3, 4 and 5 failed) before the split.

### What a deployment needs

| Need | Stateless only | With sessions | With Code Mode |
| --- | --- | --- | --- |
| A runtime that serves `fetch` | yes | yes | Cloudflare Workers |
| A Postgres database, or a store of the self-hoster's own | no | yes | yes |
| A Worker Loader binding | no | no | yes |
| Durable Objects, D1, KV, R2, Queues | no | no | no |

### Upgrades

- Server logic lives in the package. The template is an entry file and, on
  Workers, a Wrangler file. An upgrade is a package update, the store's new
  migrations, and a deploy.
- The Postgres store ships its migrations as SQL files. A migration is
  written so the previous server version still runs against the new schema,
  because the two steps are not atomic.
- The port and store interfaces are the public contract. A change to one is
  a major version.

## The repository afterwards

Proposed layout. The clearing change lists each path it removes. Every path
is under the one dual licence (PRD key design decision 19).

| Path | Licence | Holds |
| --- | --- | --- |
| `packages/bind` | AGPL or commercial | The loop kernel, if rollout step 2 keeps it. Otherwise deleted, with a smaller loop in `packages/server`. |
| `packages/contracts` | AGPL or commercial | The wire schemas and the OpenAPI document generated from them. |
| `packages/server` | AGPL or commercial | `createRallyServer`: the Responses route, the session routes, the turn lease and queue, the ports, the store interface with its test suite and the Postgres adapter, the MCP client, addressing, Code Mode, metering. |
| `apps/self-host` | AGPL or commercial | The Workers template: entry file, Wrangler file, Hyperdrive binding. |
| `apps/platform` | AGPL or commercial | The hosted Worker: accounts, keys, credit ledger, Stripe webhook, console API. |
| `apps/console` | AGPL or commercial | The hosted console. |
| `apps/site` | AGPL or commercial | The public site and API documentation. |

### What stays, reshaped

| From | Becomes |
| --- | --- |
| `packages/bind` | Unchanged if it runs inside one request with small changes. Otherwise its design is kept and its code replaced (PRD key design decision 20). |
| `packages/agent-harness`: `runHarnessWithBind`, `RunHarnessInput`, the OpenRouter Responses client, the addressing question and cascade | The core of `packages/server`, run inside one request with in-memory ports. Rally's own prompts and plugins come out. The JEV client is pointed at OpenRouter's Decisions route. |
| `apps/api/src/services/workstream-participant-model-message.ts`: the speaker trailer and `withoutForgedAttribution` | How an author reaches the model. |
| The hosted-MCP pass-through in `packages/connectors` (discovery, tool listing, calls) | The MCP client. Dynamic client registration, PKCE and refresh come out: the developer supplies the token. |
| `refusingTool` and `TOOL_REFUSALS` (`apps/api/src/services/tool-refusal.ts`) | The refusal contract in the PRD's Agent behavior section. |
| `apps/api/src/services/code-mode/` | Code Mode, minus saved Sidekick tools. |
| `apps/api/src/services/usage-metering.ts` (`emitInferenceUsage`, one idempotent event per model call in micro-US-dollars) | The `usage` port's event and the hosted ledger's input. |
| The Stripe webhook handling | Credit purchases. Plans, subscriptions and overage go. |
| Context compaction | Kept for sessions, where it also bounds what `load` reads. Its summary writer, with speaker attribution added, also serves `POST /v1/responses/compact`. |

### What carries over as design, not code

`apps/api/src/durable-objects/agent-loop-do.ts` (9,033 lines) and
`ordered-transcript-sqlite/` are deleted with the other Durable Objects.
Four of their ideas are rebuilt against the store:

| Idea | In the new design |
| --- | --- |
| A renewable SQL lease held by the running loop | The turn lease with a token, in the store. |
| One activation per queued message, each with its sender's authority | One queued turn per message, run in order by the lease holder. |
| Tool receipts written before a call and settled after | `tool_receipts`, read when a turn is found interrupted. |
| Two orderings over shared facts | One `sequence`; the model's reading order is derived from it. |

The alarm, the eviction recovery and the stream checkpoint have no
successor: nothing runs between requests, and a dropped turn is interrupted,
not resumed.

### What goes

`apps/desktop`, `apps/browser`, `apps/mobile`, `apps/mcp`,
`apps/engineering-mcp`, `apps/release-retention`; `packages/ui`,
`packages/electron-network`, `packages/skills`, `packages/prompts` (except
what the server takes), `packages/db` (replaced by the Postgres store's
schema), the first-party adapters in `packages/connectors`; `plugins/`,
`canvas-seeds/`, `patches/` that serve removed packages; in `apps/api`,
every Durable Object, the routes, artifacts, documents, terminal, telemetry,
pricing, crash and provider bridge Workers, the regional split, Canvases,
Sidekicks, schedules, memory, sandboxes and elicitation; the lakehouse
configuration in `config/`; and every document in `docs/` whose subsystem is
gone. `docs/README.md` is rewritten to index what remains.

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
| The three storage designs of 2026-08-15, one of them Postgres | Read before writing the Postgres adapter. |
