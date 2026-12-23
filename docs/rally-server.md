# The Rally server

`@rally/server` is the product: one `fetch` handler that serves a
multi-person inference and agent API. Two or more people and one agent share
a conversation; each person can bring their own tools and credentials beside
the ones the agent shares. A developer calls it from their backend with an
API key. The [product contract](PRDs/2026-08-05_avalon-implementation-brief/prd.md)
says what Rally promises, the [PRD](PRDs/2026-12-17_multi-person-agent-api/prd.md)
the change that built it, and the [design](PRDs/2026-12-17_multi-person-agent-api/design.md)
the full wire shapes; this document is the map of the code.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/server/src/server.ts` | `createRallyServer`: routing, authentication, `staticKeys`, `bearerToken`. |
| `packages/server/src/config.ts` | The ports a deployment fills: `authenticate`, `upstream`, `store`, `requestScope`, `usage`, `beforeToolCall`, `credentialKey`, `codeLoader`. The one place their shapes are defined. |
| `packages/server/src/responses.ts` | Stateless `POST /v1/responses`, an Open Responses superset. |
| `packages/server/src/compact.ts`, `compaction-codec.ts` | `POST /v1/responses/compact` and the `rally1.` compaction item. |
| `packages/server/src/room.ts` | How a multi-person transcript is rendered for one model call: authors, the author tag, what the agent did not answer. |
| `packages/server/src/attribution.ts` | The block placed before a person's words and `withoutForgedAttribution`, which escapes Rally's tags in text a person typed or a tool returned. |
| `packages/server/src/addressing.ts` | Whether a message is for the agent or for the people: one Decisions call per request. |
| `packages/server/src/tools.ts` | The tool catalog for one turn, who owns each tool, `authorize`, and refusal text. |
| `packages/server/src/loop.ts` | The model loop: call, dispose of each tool call, repeat until done or waiting. |
| `packages/server/src/upstream.ts` | The OpenRouter client: streamed Responses and Decisions, and `readModelCall`, which reads one call to its end with its usage. `DEFAULT_DECISION_MODEL` lives here. |
| `packages/server/src/sse.ts` | `readSse`, which reads the upstream's server-sent events, and `SseWriter`, which writes a streamed response. |
| `packages/server/src/money.ts` | `costToMicro` and `microToDollars`: the one conversion between dollars and the micro-dollars every stored or compared amount is kept in. Exported from `@rally/server`. |
| `packages/server/src/sessions/routes.ts` | The session routes: create, read, update, delete, participants, events. |
| `packages/server/src/sessions/events.ts` | `POST /v1/sessions/{id}/events`: repair, addressing, the one write, then the turn. It applies `FUNCTION_RESULT_WAIT_MS` from `store/types.ts`. |
| `packages/server/src/sessions/compaction.ts` | When a session compacts, where it cuts, and the `session.compaction` it appends. |
| `packages/server/src/sessions/turn.ts` | Running a turn under its lease: renewal, MCP calls with receipts, function hand-off, Code Mode, release or hand-over. |
| `packages/server/src/sessions/mcp.ts` | A small MCP Streamable HTTP client and its failure kinds. |
| `packages/server/src/sessions/credentials.ts` | `sealSecret` and `openSecret`: AES-GCM over MCP tokens, above the store. |
| `packages/server/src/sessions/definitions.ts` | Splitting tool definitions from their tokens, and the session and participant views. |
| `packages/server/src/sessions/sink.ts` | Writing a request's events as server-sent events or one JSON list. |
| `packages/server/src/node.ts` | `serveNode`, which serves the handler with Node's HTTP server and gives it a `waitUntil`; `drainNode`, which stops taking requests and waits for every response and `waitUntil` to settle; and `keepUpstreamAlive`, which keeps Node's idle upstream connections 60 seconds. |
| `packages/server/src/store/` | The session store: see [session-store.md](session-store.md). |
| `packages/server/src/code-mode/` | Code Mode: see [code-mode.md](code-mode.md). |
| `packages/contracts/src/api.ts` | The wire schemas both shapes parse with. |
| `packages/contracts/src/openapi.ts` | The OpenAPI document, built from those schemas. `pnpm openapi` writes `packages/contracts/openapi.json`; rerun it when a schema changes. |

## How it works

### Two shapes

**Stateless.** `POST /v1/responses` takes what OpenAI's Responses API takes,
plus `participants`, `author` on each message, `addressing` and
`on_behalf_of`. The developer holds the transcript and sends it each time.
Only function tools are accepted; the developer runs them. A request that
needs state (`store: true`, `previous_response_id`) is refused with
`stateless_only`. Output can hold two Rally items: `rally:no_reply` when the
newest message was for the people, and `rally:refused_call` when the agent
called a tool the acting person may not use. With two or more participants
the default `addressing.mode` is `auto`, which makes a decision call before
the answer call; `always` skips it and its latency, for an app that wants
the agent to answer every message.

The response is a complete Open Responses response object, so a client that
validates the schema accepts it. Settings the request left out are reported
with the Responses defaults (`tool_choice: "auto"`, `temperature: 1` and so
on), `store` and `background` are always false, and `tools` lists the tools
the model was shown, a personal tool with its ownership note. `usage` carries
`input_tokens_details.cached_tokens` and
`output_tokens_details.reasoning_tokens` as the upstream reported them, plus
Rally's `cost` and `cost_details`. A streamed response is OpenAI's events
and nothing else, because the OpenAI SDK's stream helper throws on an event
type it does not know: `addressing` rides on the response object from
`response.created` on. The Open Responses compliance suite passes
every HTTP test; its WebSocket tests fail because Rally has no WebSocket mode
(PRD non-goal 2).

**Stateful.** `/v1/sessions` keeps the conversation in the store. A session
has an agent, participants (each with optional tools and MCP tokens), and an
ordered event log. A developer posts events (messages, function results) and
reads events back by sequence. MCP tools run inside Rally with the acting
person's token; function tools are handed back to the developer and the turn
waits.

**Discovery.** `GET /openapi.json` serves the OpenAPI document with
`servers` set to the request's origin, so a client or an agent that finds it
calls the host it came from. `GET` and `HEAD /.well-known/api-catalog` answer
an RFC 9727 API catalog: a linkset naming that document, the docs and
`/health`. Both need no key and allow any origin, because they describe the
API and hold nothing of any account's.

### Before a route runs

Work that depends only on the deployment is done once per isolate and kept
by the value it came from: `staticKeys` hashes the configured keys once per
configured value and only the presented key per request, and compares
hashes, never keys, as it always has; `credentials.ts` imports the credential
key once per key text, not extractable. A failed hash or import is not kept,
and a changed secret is computed afresh. Neither is authority: each decides
exactly what the configured value decides.

Every package imports zod as a namespace, `import * as z from "zod"`, never
the named `z`. The named export refers to all of zod, its 364 KiB of locale
messages included, so no bundler can leave any of it out; on 2026-12-17 the
namespace import took the self-host Worker from 1,175 KiB to 608 KiB
(209 to 130 KiB gzipped) and the platform's from 1,196 to 628 KiB, which is
script the isolate parses on every cold start. The OpenAPI builder
(`openapi.ts`, with `z.toJSONSchema`) is in both Workers because the server
serves `/openapi.json`; it adds 14 KiB (3 KiB gzipped) to the self-host
Worker and runs on the first request for the document, not at start. The
generated `openapi.json` is 39 KiB, so bundling it instead would cost more.

### A request on a session

`handleEvents` does this, in order:

1. **Load.** One store read returns the session, roster, credentials, the
   items the model needs, the turn that holds the session, and waiting calls.
   An MCP entry with no cached tool list is listed from here on, beside the
   decision and the write (see "MCP credentials" below).
2. **Repair.** An expired lease marks its turn `interrupted`. A function call
   that has waited longer than `FUNCTION_RESULT_WAIT_MS` (60 seconds, a
   founder decision) gets `tool_result_not_received` as its output.
3. **Decide addressing.** For messages in `auto` mode, one Decisions call says
   whether each is for the agent. `always` and `never` skip the call, and so
   does a message whose client event id the load found already stored: a
   retried request pays for no second decision. At the budget no message is
   judged, and one in `auto` mode is stored with no `addressing`. The
   decision is a whole model call before the answer call starts, so an app
   that wants the agent to answer every message sets the agent's
   `addressing.mode: "always"` (or a message's `reply: "always"`) and pays
   neither its cost nor its latency.
4. **Write once.** One `append` stores the repair, the new events, any new
   turn, and either takes the lease or queues the turn behind the holder.
5. **Run.** If this request took the lease, it runs the turn and every turn
   queued behind it, streaming their events. Otherwise it returns
   `session.turn.queued` and the holder's request carries the new turn. If
   another request wrote between this one's load and its write (its first
   sequence is not the next after the loaded one), it reloads once before
   running, so the turn sees every result and message stored ahead of it.
   That extra read happens only on the contended path.

Removing a participant and raising a session's budget can free the session;
the same write starts the oldest queued turn, and the request runs it.
`POST /v1/sessions/{id}` answers with the session and `events`: what the
update stored and, when a raised budget started a queued turn, that turn's
events, followed by an `error` event if it failed, as
`DELETE .../participants/{id}` does.
A turn stopped for `insufficient_credits` holds the queue, as a budget does:
the next message after a top-up starts it. So does a turn released after its
caller left (see "The caller goes away mid-turn" below): the session is free
with its queue held, and the next `POST .../events`, whatever it carries (a
message for the people, a tool result, a cancel), starts the oldest queued
turn and streams it, as does a session update or a participant removal that
leaves the session free. Nothing else starts it. When the addressing decision itself
is refused for credit, the message gets `rally:no_reply` reason
`insufficient_credits` and no turn starts. A `session.input.respond` at the
budget or out of credit gets the same `rally:no_reply`, never a turn that
could not run.

A turn resumed after its function results reports and stores its usage across
both runs, and its budget check starts from the session's total as the
resuming write left it, so a decision that write paid for counts.

A steer or cancel that arrives during a turn's last step is read once more
before the turn is settled (one `renewTurn` after the answer): a steer from
the acting participant takes another step, and a cancel settles the turn as
`cancelled`.

A running turn renews its lease every `turnLeaseRenewMs` (5 seconds by
default). It stores a step's items together, in one append once the step's
tool calls are done: what the model wrote, then what each call became, in
call order. The last step's items, when it made no tool call, are stored by
the release itself, with the turn's end, so a plain answer costs one write
after the model call, not three; a steer that renewal reads first stores
them before the next step. Items are still streamed live as they happen.
When the model calls a function tool, the turn releases with `waiting`: the
session stays held by that turn with no lease, and the request that posts
the last result takes it back and resumes.

A turn reads the session's items in the order the agent read them, not the
order they were stored (`readingOrder` in `room.ts`). A message sent while a
turn runs is stored before that turn's later items, though that turn never read
it: a message for the agent starts its own turn, which queues, and a message
between people waits for the next turn. The agent first reads a message when
its own turn starts, or the next turn when it started none, so it moves to just
after the last item a turn stored before that start (`turnStarts` from `load`);
a message no turn has read yet goes after every turn's item. A message whose
own turn is still queued is left out of the turns ahead of it: a turn that read
it answered it, and its own turn then answered it again. So a steer sent while
a turn waits on a tool result, which queues as its own turn, is not read by the
turn that is waiting. Steers requeued as one turn stay together. A
`session.input.respond` starts a turn on a message already stored, so other
turns read that message where it was; the respond's own turn reads it last and
without the room marker, so that it answers it, unless unfinished tool work for
that same message is last. Tool work for another message never stays last: the
turn would go on with another person's request. A respond that names no message
answers the newest one before it, not one after it in the same request. When
only that message comes before a function call, whether at the start or after a
compaction, whose summary is not in the input, it stays there and is repeated
at the end, because Gemini refuses an input that starts with a function call
(400). Guard: `test/respond-order.test.ts`. In log order a queued turn's input ended with the earlier answer, which
Gemini refuses as "assistant prefill" (400) and which other models read as the
message already answered, and every later turn read that answer as a reply to
the message after it. A steer stays where it was stored, since the turn it
joined read it, unless that turn never did and it was requeued (`requeued` from
`load`), when it moves like any other message. A steer the turn read can still
sit before items the model wrote in the step it arrived during: nothing stored
marks the step that read it.

### How a session compacts

A session compacts when `compactAt` is set (`RALLY_COMPACT_AT` in the
self-host template) and a turn that answered made a last model call whose
input and output tokens together exceed `compactAt` times the model's context
window. Input plus output, because the next call carries at least both. The
option is a share in (0, 1], refused otherwise when the server is built, and
it ships unset everywhere: unset, nothing compacts and nothing is looked up.
The number is the team's to set
([adding limits](adding-security-defensive-and-other-limits.md)).

The check runs after the turn's release, under `waitUntil`, so neither the
first byte nor the turn's end waits for it, and the next queued turn starts
at once. Only a turn that completed is checked: not one that failed, was
cancelled, waits on the developer, or stopped at its budget or out of credit,
and not one whose session is at its budget. The window is `context_length`
from OpenRouter's catalog entry for the agent's model (`Upstream.contextLength`,
`GET /model/{author}/{slug}`, a routing variant such as `:nitro` looked up as
its base), fetched per turn and not cached: the lookup starts beside the
turn's first model call, when `compactAt` is set, and is read after the
release, so it costs the turn no wait. If the catalog cannot be read or
does not list the model, the session does not compact and the server logs
`{"event":"rally_compaction_skipped","reason":...}` with one of
`model_list_unreachable`, `model_list_failed` (with the `status`),
`model_not_listed`, `context_length_missing` or `nothing_to_summarize`.

Compacting (`sessions/compaction.ts`) reads the session once more, splits it
with the stateless tail rule, and moves the cut earlier for two things a
session has that a stateless transcript does not: a message a queued turn
will answer stays, since it can sit before another turn's answer and still be
owed, and a function call stays with its output. The summary writer in
`compact.ts` (the one `POST /v1/responses/compact` uses) summarizes the head,
and one `session.compaction` event is appended holding the `compaction`
item and `from_sequence`, the first sequence it does not cover. No lease
fences it, since the turn has been released, so the append names the latest
compaction its read saw (`ifLatestCompaction`) and the store writes it only if
that is still the latest: of two compactions that overlap, the first written
wins, and the other is logged `rally_compaction_skipped` reason `superseded`.
A message the session's holder still owes is kept in the tail with the queued
turns' messages, because the release may have handed the session to a turn
that is answering it while the summary is written. `load` then returns that item first and every item from
`from_sequence` on ([session-store.md](session-store.md)), so the next turn
reads the summary in its instructions and the tail verbatim. The event is the
server's own: no stream, event list or session read shows it, though
`last_sequence` counts it.

The summary is a model call like any other: metered once as `kind:
"compaction"` with the acting participant and added to the session's usage
and budget, with the compaction's append or, when that is not written, an
append of its own. The usage port's verdict on it is not read: the turn has
ended, so a refusal no longer holds the queue. A summary that fails or comes
back blank is still metered if it was charged, logs
`{"event":"rally_compaction_failed","code":...}`, and leaves the transcript
as it was. On Workers, `waitUntil` lasts 30 seconds after the response: a
summary cut off there is charged by the upstream, not written, and tried
again by the next turn past the share.

### Who may use a tool

Every tool has an owner: the agent (shared) or one participant. `authorize`
checks a call against the acting participant, the person whose message
started the turn. A call to someone else's tool is not run; the model gets a
refusal that names the owner, and the developer sees `rally:refused_call`.
`beforeToolCall` can rewrite arguments or refuse with a code before any call.
Nothing asks a human to approve a call.

A step's MCP and function calls run together, each authorized, checked by
`beforeToolCall`, receipted and settled on its own, so `beforeToolCall` may
see one step's calls at once and must not depend on their order. Their items
are stored in call order whatever order they finished in. `code_execute`
programs run one after another, so their receipts and appends keep one
order.

### MCP credentials

A participant's MCP entry carries its token. `definitions.ts` splits the
token from the definition, `credentials.ts` encrypts it with the key from
`credentialKey`, and the store keeps only ciphertext (`v1.<iv>.<ct>`). The
account, session, owner, server label and server URL are the AES-GCM
additional data, so a ciphertext copied to another row or pointed at another
server fails to decrypt (`credential_unreadable`) instead of sending one
person's token for someone else. At call
time the turn opens the acting participant's entry for that server label, or
the shared entry, or refuses. A 401 or 403 from the server becomes
`credential_rejected` and a `session.credential.rejected` event.

A call reads the entry's credential at call time, so a token replaced
mid-turn is used from the next call; the turn reuses a client only while the
stored ciphertext is unchanged. A call is also checked against the
`allowed_tools` of the entry whose credential it would use. The model's
catalogue is the union across owners, so a tool only another owner allows is
refused: `tool_belongs_to_another_participant` naming those owners,
`tool_needs_a_participant` with no one acting, or `tool_refused_by_policy`
when no participant's entry allows it. Rally does not follow an MCP server's
redirect; the call fails with `mcp_error` naming it, because the target was
never checked against `isPrivateAddress`.

Each entry's tool list is cached on it. A create and a participant's join
list their new entries after the response, under `waitUntil`, so the first
turn reads them from the cache. An entry still without one is listed from
the events request's load on, beside the addressing decision and the write,
all such entries at once, and the catalog is built in its usual order
whatever order they answered in. The cache is written under `waitUntil`, not
awaited. An entry whose listing fails is left out of that turn and logged
`rally_mcp_list_failed`, and is listed again next turn.

An MCP call's store work is one round trip: its receipt is started beside
the credential's read, and its settlement is written with the append that
stores the call's item. A call whose turn lost its lease before that append
settles its receipt alone. While the model is still streaming a step, an
MCP call it announced opens its server's session (`initialize`) once the
acting participant may make it, so the handshake is not on the call's path;
the call itself is sent only after the handshake. As the call starts, after
authorization and `beforeToolCall`, a streamed request gets
`session.item.added` for its `mcp_call` with `status: "in_progress"`; the
item's `session.item.done` follows when it is answered, and no second
`added` is sent.

One MCP request, sending and reading its answer, may take 30 seconds
(`MCP_TIMEOUT_MS` in `sessions/mcp.ts`, a founder decision, 2026-12-17;
`mcpTimeoutMs` sets it, for tests). Nothing else bounds a developer's MCP
server, and one that never answered held the turn and the session with it.
A listing past it leaves the server out of the turn and logs
`rally_mcp_list_failed` with `timed_out: true`; a call past it is answered
`mcp_server_unreachable` if it was never sent or `mcp_call_outcome_unknown`
if it was, its receipt settled to match, and logs
`{"event":"rally_mcp_timeout","server_label":...,"phase":"call","kind":...}`.

### Metering

Every model call, including the addressing decision and a compaction
summary, goes to `usage.record` with its provider cost, once. That holds on
the error paths too: `readModelCall` in `upstream.ts` reads a call to its
end and reports the usage a `response.failed` carries, and the upstream
client takes no abort signal, so a caller going away never cuts a call
short. The loop then sends the caller nothing more, meters the call, and
throws instead of starting another. The default port logs one line. A port
that answers `{refuse: "insufficient_credits"}` stops the turn the way a
budget does, after the addressing decision as after a model call. The call
that finished the answer, a step that made no tool call, is the exception
(founder decision, 2026-12-17): its debit goes to the usage port under
`waitUntil` and nothing waits for it, because its verdict could only relabel
an answer already whole. A stateless response's `response.completed` and
JSON body go out without it; a session turn sends it once the turn is
released and its end sent, so on a request's one connection the release
does not queue behind the ledger. So a finished answer
that spends the last credit reads `completed`, and the next request meets the
spent balance. The addressing decision is still debited before the answer
call starts; a stateless request whose decision answers nobody is debited
after its response. The session's usage and budget are kept exactly as before: the
turn adds each call's cost itself, whatever the port does. A
session's budget is checked after each model call, before the next; when it
is spent, the turn ends and a message is answered with
`rally:no_reply` reason `budget_reached`. A session at its budget, by status
or by usage reaching the limit, pays for no addressing decision: every
message is answered with `rally:no_reply` `budget_reached`. A decision whose
own cost reaches the limit starts no turn. A turn resumed at the budget
stops with `budget_reached` before calling the model.

**Budget arithmetic is in integers.** Each call's provider cost becomes whole
micro-dollars in one place, `costToMicro` in `money.ts` (`Math.round` of
dollars times 10^6, so a half rounds up), and the session's usage, each
participant's share, the turn's usage and the budget are added and compared
as micro-dollars. The wire stays in dollars (`microToDollars` at the edge):
a session's `budget` and `usage.cost`, and a turn's `usage.cost`. Adding
dollars as floats would stop a turn early or late at the limit (0.7 + 0.1 is
under 0.8), and the stored total would drift from the sum of the calls.
The usage port still gets each call's `cost` as the upstream reported it;
the hosted platform converts it with the same `costToMicro`, exported from
`@rally/server`, so its ledger and the session's usage agree to the
micro-dollar. The stateless response's `usage.cost` is a sum for one
request, neither stored nor gating, and stays in the provider's dollars.

A running turn checks against the budget as its last append or lease
renewal returned it, so a budget raised, lowered or removed mid-turn counts
from the turn's next write or renewal, with no extra read. A turn that
stopped at the budget after a full answer reads the limit once more in its
last renewal, and completes if a raise lifted it. The release does not take
the turn's word for it: the store marks the session `budget_reached` only
when its usage has reached the limit as stored under its lock.

**A missing cost is not a free call.** OpenRouter includes `usage.cost` in
every response on both APIs; the Responses API has no parameter to ask for
it, so Rally sends none. A response whose usage has no numeric `cost`, or a
BYOK call with no `cost_details.upstream_inference_cost`, is metered at zero
with `costMissing: true` on the usage event, and Rally logs
`{"event":"rally_cost_missing",...}` with the usage id, kind, model, account,
session, turn or response id and token counts, never what the model or the
provider wrote. What to charge for such a call is the usage port's decision.

## Invariants

- **A person is the author of their message; the key is the audit record.**
  The developer's key may post as any participant. Authorization is checked
  against the participant named, never against the key. Breaking this lets
  one person's message run another's tools. Guard: `test/stateless.test.ts`
  (acceptance 4) and `test/sessions.test.ts` (acceptance 5).
- **A token never leaves the server in a response or an event.** Session and
  participant views list server labels, never tokens. Guard: the create, read
  and delete test in `test/sessions.test.ts`.
- **One store read and one store write before the model is called, six
  statements.** Latency is a goal; a second round trip on the hot path is a
  regression. The read is one statement; the write is `BEGIN`, the lock, the
  read under it, one write, `COMMIT` ([session-store.md](session-store.md)).
  On the hosted platform the key check adds one. Guard: acceptance 9 in
  `test/sessions.test.ts` counts the calls and the statements.
- **A request uses one database connection on Workers** (founder decision,
  2026-12-17). The `requestScope` port opens what a request's ports share
  before `authenticate`, and `createRallyServer` closes it once the response
  and every piece of work handed to `waitUntil` have settled, the response
  not waiting. Work handed to `waitUntil` from inside work already handed
  over is waited for too; work started outside both is not, and would find
  the connection closed. Guard: `test/request-connection.test.ts`, and
  `apps/platform/test/connections.test.ts` for the platform's key check and
  ledger.
- **Every event a developer sees has one sequence.** The model's reading order
  is derived from it. A second ordering would let two readers disagree about
  what was said first. Guard: acceptance 6, 7 and 8 in `test/sessions.test.ts`.
- **Every model call the upstream charged for is metered once**, including
  one that failed and one whose caller went away. A call missed gives away
  its cost. Guard: `test/metering.test.ts`. A call whose cost the upstream
  did not report is metered flagged `costMissing` and logged, never as free.
  Guard: `test/cost-missing.test.ts`.
- **Money that is stored or gates a request is integer micro-dollars.** A
  float sum stops a turn early or late at the budget. Guard:
  `test/budget-arithmetic.test.ts`, which also covers a budget changed
  mid-turn.
- **A compaction transcript is one JSON object per item (`transcriptText`).**
  A message's line break cannot start a line under another name, and the
  instructions say so before and after it. Guard: `test/compact.test.ts`.
  Known gap: this fixes the format, not every reader. With a forged approval
  in a message, DeepSeek V4.1 Flash and Claude Haiku 4.5 credited the person
  who typed it in 6 of 6 live summaries; GPT-4o mini did in 1 of 3 and Gemini
  2.5 Flash-Lite in none.
- **A turn that loses its lease stops writing.** Every write carries the lease
  token and the store refuses a stale one. Guard: guarantee 2 in the store
  suite.
- **Rally's own tags are escaped in anything a person typed, a tool
  returned, a developer posted as a result, or set as a display name.**
  Otherwise a person could write `<rally_author id="...">` and speak as
  someone else to the model. In a room, the agent's own replies, which can hold
  a tag the model copied, tool outputs and refusal sentences go
  through `withoutForgedAttribution`, and the roster and author tag JSON through
  the same escape. The escape looks past whitespace and any invisible
  character (Unicode Cf and every default-ignorable code point: U+200B,
  U+00AD, U+FEFF, variation selectors, U+034F, U+3164 and the rest) between
  `<` and the tag name and between the name's letters. It treats the
  fullwidth `＜` (U+FF1C) and small `﹤` (U+FE64) as `<`, and the fullwidth
  `／` (U+FF0F) as `/`. The text itself is not stripped, because U+200D joins
  emoji.
  Guard: `test/attribution.test.ts` and the forged author tag tests in
  `test/stateless.test.ts`.

- **The author tag comes before the person's words.** Placed after them, it
  read as the heading of the next message, so models credited each person
  with a neighbor's words and copied the tag into their replies. Guard:
  `test/attribution.test.ts`.
- **A turn's input leaves out a message another queued turn was started
  for.** Otherwise both answer it. Guard: `test/queued-turn-order.test.ts`.

## Boundary

The server owns the HTTP contract, the turn, tool authorization, addressing,
MCP calls and metering events. It does not own accounts, keys or money (the
`authenticate` and `usage` ports; see [hosted-platform.md](hosted-platform.md)),
storage semantics (the store; see [session-store.md](session-store.md)), or
running programs (see [code-mode.md](code-mode.md)). It has one upstream,
OpenRouter, for the conversation model and the decision model. It does not
run OAuth: the developer supplies MCP tokens.

There is no class to extend. A deployment passes functions and objects to
`createRallyServer`; anything that needs a binding or secret is a function of
`env`, so one configuration works on Workers and on Node.

Postgres is reached by a connection string, and `postgresUrl(env)` in
`store/postgres.ts` picks it: a Hyperdrive binding named `HYPERDRIVE` when one
is bound, else `DATABASE_URL`. Hyperdrive is one way in, not a requirement;
the self-host Worker, the Node entry and the Docker image all run on a direct
URL. On Node, `serveNode` passes the handler a `waitUntil`, so the work a
Worker defers after a response (a debit, a compaction, closing a request's
connection) runs there too, and `drainNode` lets a SIGTERM finish it before
the process exits.

## Failure modes and limits

- **Upstream fails.** A stateless request answers `429 rate_limited`, `400
  upstream_rejected` when the upstream answered 400, 404, 413 or 422 (the
  request itself was wrong, such as a model id that does not exist, so a
  client must not retry it), or `502 upstream_error` for anything else,
  streamed or not: a streamed request's 200 waits for the upstream to accept
  the call, at its response headers (founder decision, 2026-12-17), not for
  its first event. After that, the stream ends with `response.failed`, which
  carries the items already sent and the usage charged so far, even when the
  upstream's first event is its error. A session turn ends
  `failed` with the upstream's code and the session is released. The caller
  and the event log get the code in Rally's words. The provider's code is
  kept only when it is code-shaped (`providerCode` in `errors.ts`, over
  `codeShaped`), else Rally's fallback (`http_<status>`, `response_failed`,
  `stream_error`) stands in. The log line `rally_upstream_error` records the
  status and code only; the upstream's own message goes nowhere, since
  provider prose may quote the request. A compaction whose summary the model
  finished blank fails `summary_empty`, metered, rather than replace the
  transcript's head with nothing.
- **The caller goes away mid-turn.** The request's signal aborts. The model
  call in flight is read to its end and metered, with nothing more sent to
  the caller (`SseWriter` stops waiting for a reader once the signal
  aborts); no other call starts. The turn stops renewing, and the next
  request finds the lease expired and marks the turn `interrupted`. Nothing
  resumes a dropped turn. `createRallyServer.fetch` hands every route's
  promise to the runtime's `ctx.waitUntil` when it has one, and a stream
  hands over its tail as well, so on Workers the read outlives the caller
  whether or not the request streamed; on Node the process keeps it alive.
  A turn that still reaches its release after the caller left hands the
  session to no queued turn: one handed to this request would run for nobody
  and stop at once, and its person would lose their answer. It releases with
  the queue held, as for spent credit, and the next events request, whatever
  it carries, starts the oldest, as do the other triggers in "A request on a
  session" above. A turn that would have waited on the developer but is
  settled cancelled at its release holds the queue the same way. A hand-over the release made just before the caller
  left still runs for nobody; that narrow window is accepted. Its cost, and
  that of a release that finds its lease lost, is added without a lease.
  On Workers the request's signal fires on a disconnect only from
  compatibility date 2026-11-17 or with the `enable_request_signal` flag,
  which both `wrangler.jsonc` files set; without it, a turn whose caller left
  keeps starting calls.
- **Known gap: Workers keeps that work alive for 30 seconds at most.**
  `waitUntil` extends a request by at most 30 seconds after the caller
  disconnects. A model call still running 30 seconds after its caller left
  is cut off there and is not metered, and an MCP call cut off the same way
  leaves its receipt `started`, so a later turn reports it `unknown`. This is
  accepted for now and is the team's to decide on; Node has no such limit.
- **An unexpected error.** It is logged as `rally_unhandled_error` with the
  error's name, a schema failure's diagnostic code and where it was thrown,
  never its message, and answered `internal_error`, whether it happens
  before the response or in a stream. It is logged too when the caller has
  already left and nobody is answered (`logIfUnexpected`); the caller's own
  abort is not.
- **A function result arrives late.** After 60 seconds the call is repaired
  with `tool_result_not_received`; a result posted afterwards is refused with
  `session.tool_result.rejected` reason `not_waiting`.
- **A turn is cancelled while the model writes.** The turn learns of the
  cancel at its next lease renewal, so within `turnLeaseRenewMs`. It then ends
  at once: no more text is sent, the text already sent is stored as a message
  with `status: "incomplete"`, the cut call's reasoning is dropped, and the
  next queued turn starts. The model call is still read to its end and
  metered, without the lease, and the response stays open until it is, because
  work left after a response has only 30 seconds on Workers. A client shows the
  turn as ended at `session.turn.cancelled` and reads on to the end of the
  stream: the same stream can carry the next queued turn, and closing it stops
  that turn. A caller who did not stream gets their JSON once the call ends.
  The cancelled turn's own `usage` leaves the cut call out; the session's usage
  has it. A cut call the upstream never reports usage for is logged as
  `{"event":"rally_usage_missing",...}` with the model, session and turn.
  One cut call per request finishes behind the next turn this way. When a later
  turn of the same request is cancelled too, its text stops at once, but its end
  waits until the earlier cut call is counted: otherwise a person who asks and
  cancels again and again holds one more model call open each time, before the
  account is charged for any. Guard: `test/steer-and-cancel.test.ts`.
- **An answer spends the account's last credit.** Its debit is sent after the
  turn has ended, so the next queued turn has already been handed the session.
  That turn runs, and its release holds the rest of the queue (`Carried`). A
  cut call's debit does the same. Guard: `test/session-scheduling.test.ts`.
- **The same cancel, in a session with a budget.** The text stops at once, but the
  turn keeps the session until the cut call's cost is counted, so
  `session.turn.cancelled` and the next queued turn wait for the call to end.
  Otherwise a person who cancels and asks again passes the budget by one call
  each time. That turn's `usage` includes the cut call.
- **The turn after a cancelled one waits on the developer.** A function result
  is due in 60 seconds, so the response ends at once at
  `session.requires_action`, and the cut call is metered behind it. On Workers
  a call still running 30 seconds later is then not metered.
- **A turn is cancelled while it waits on the developer.** Each call it
  handed out is answered in the cancelling write with a `turn_cancelled`
  refusal (`TURN_CANCELLED_OUTPUT`). Every top-level `function_call` is sent
  to the model on every later turn, and the upstream refuses one with no
  output, so a call left unanswered would leave the session unable to answer
  again.
- **The upstream reuses a call id within one turn.** Receipts, pending calls
  and a program's calls are keyed by ids Rally mints (the item's id, or the
  program's `rally:code_call` id and the call's position), so the calls stay
  apart; the upstream still reads its own call ids.
- **An MCP call's outcome is unknown.** The receipt written before the call
  stays `started`; a later turn reports the call as `unknown` rather than
  running it again.
- **No store configured.** Session routes answer `404 sessions_not_configured`;
  the stateless endpoint works.
- **No database configured.** A deployment whose store reads `postgresUrl`
  with neither `HYPERDRIVE` nor `DATABASE_URL` set answers
  `500 database_not_configured`, naming both.
- **Shutdown on Node.** On SIGTERM or SIGINT the Node entries stop taking
  requests and wait for running responses and their `waitUntil` work, with no
  deadline of their own: the host's grace period is the limit. A turn the
  host kills mid-answer is reported `interrupted` once its lease lapses.
- **Numbers.** The lease is 30 seconds and is renewed every 5 seconds, by
  founder decision (PRD open question 2). One MCP request may take 30
  seconds, by founder decision (2026-12-17). There are no size caps by founder
  decision. Connection numbers are the founder's (2026-12-17): on Workers one
  database connection per request; on Node the pool keeps an idle connection
  5 minutes and always one (`NODE_POOL_IDLE_MS`, `NODE_POOL_MIN` in
  `store/postgres.ts`), and `fetch` keeps an idle upstream connection 60
  seconds (`UPSTREAM_KEEP_ALIVE_MS` in `node.ts`, set by the Node entries
  through `keepUpstreamAlive`), where Node's default of 4 seconds made a
  developer who paused longer pay a new TLS handshake to OpenRouter before
  the model call. One connection per request serializes a request's
  statements; MCP listings or calls made together wait on one another's
  statements, which costs less than the connection each opened before.
  `GET /v1/sessions/{id}/events` with no `limit` returns 500 events
  (`DEFAULT_EVENTS_PAGE` in `sessions/routes.ts`, founder decision
  2026-12-17); before, it returned the whole log in one response, so a long
  session's listing grew without bound. `has_more` says when to read on with
  `after`. A caller's own `limit` is not capped.

## Testing

`pnpm --filter @rally/server test` runs on Node against a real Postgres (see
[testing.md](testing.md)). `test/helpers/upstream.ts` is a fake OpenRouter:
queue model steps with `queue(...)` and read what Rally sent from
`responses` and `decisions`; a step can fail (`fail`), end incomplete
(`incomplete`), stop short (`cutOff`), be refused (`refuse`) or wait on a
promise the test resolves (`hold`). It refuses, as OpenAI does, any request
whose input has a `function_call` with no output, so every test guards that.
`callIdsPerResponse` numbers call ids from `call_0` in each response.
`errorEvent` accepts a call and sends only an `error` event; `intercept`
answers a request before the queue, for a call made beside others in no
fixed order (a summary written while the next turn runs); `decisionHold`
holds every decision's answer.
A step's `holdText` waits halfway through its text, and `reasoning` puts a
reasoning item before it.
`contextLengths` is its model catalog, served at `GET /model/{id}`, and
`modelLookups` records what Rally looked up; a step's `usage.input_tokens`
sets what a call reports, which is how `test/session-compaction.test.ts`
crosses `compactAt`. `test/helpers/mcp.ts` is an MCP server that
echoes the bearer it receives; it records every request's method in
`requests`, can `hold` a method's answers, and counts those held in `open`.
`test/turn-path.test.ts` counts what a turn waits for: MCP requests open
together, the store calls an MCP call makes, and what is sent before the
work that follows it. `test/helpers/rally.ts` starts the server on a
random port. Acceptance numbers in test names refer to the PRD's list.

Trap: a fake with a method named `then` is a thenable and hangs every
`await`; `FakeUpstream.queue` is named so for that reason.

## Security and trust model

The API key is trusted fully and is meant to live only in the developer's
backend. Everything in a request is trusted as the developer's statement of
who said what. MCP server URLs are the one input Rally acts on outside
itself: on the hosted platform they must be public addresses
(`mcp_server_not_public`); a self-hoster may set `allowPrivateMcpAddresses`.
The check reads the URL's host in every spelling the URL parser keeps (a
trailing dot, an IPv4 address inside an IPv6 one) but resolves no name. On
Workers that is enough, because a Worker cannot reach a private address. On
Node a public name can resolve to a private address, so the self-host Node
entry passes `publicAddressFetch()` from `@rally/server/node` as the
`fetchMcp` port: it checks the addresses a name resolved to inside the
connection, so what is checked is what is dialed, and refuses a name with
any private address (`rally_mcp_list_failed` with `reason:
"private_address"`; a call is refused as `mcp_server_unreachable`). A Node
deployment built on `createRallyServer` directly gets this only by passing
the port.
Tokens are encrypted above the store with a key the store never sees, and
bound to the row and server they belong to.

Rally's own cryptography is symmetric or a hash: AES-256-GCM for tokens,
SHA-256 for key hashes, HMAC-SHA256 on the hosted platform.
At these sizes a quantum computer halves their strength at most, which leaves
about 128 bits, so they need no change. The only public-key cryptography on
any path is TLS, and Rally sets no TLS version, cipher or key-exchange group
anywhere, the SDKs included: a pinned group would switch off the hybrid
post-quantum key exchange (`X25519MLKEM768`) each runtime now offers by
default. Node must be 22.20 or later for that default (the first 22.x release
with OpenSSL 3.5); the self-host README covers Workers and Postgres. Rally
does not reject clients or origins that cannot do post-quantum key exchange:
developers' MCP servers are any host, and many cannot yet.

## Changelog

### 2026-12-22 — Each message is read once, under its author's name, and a cancel ends the answer

**What changed:** The `<rally_author>` tag, and a person's own instructions,
go before the person's words instead of after them. A turn no longer reads a
message that another queued turn will answer. A `rally:no_reply` marks the
message it names as said to the room, not the messages stored beside it. A
cancel ends a turn mid-answer and keeps the text already sent. The turn a
`session.input.respond` starts reads the message it answers last, where its
input could end with an earlier answer. A request whose earlier answer or cut
call spent the account's last credit holds its queue one turn later; before, it
ran the whole queue.

**Why:** A sweep of the hosted platform with scripted group chats found all
of it. Models took a tag placed last as the heading of the next message, so
they named the wrong speaker (`google/gemini-2.5-flash-lite` was right in 4 of
12 trials, and in 12 of 12 with the tag first) and copied the tag into
replies. A queued turn also answered the questions waiting behind it. The room
marker went by position, which a message sent during a turn does not keep. A
cancel was read only once the model call ended, about 18 seconds later. A
respond on a message between people was answered in 1 of 12 trials: the input
ended with an earlier answer, which Gemini refuses.

**Considered and rejected:** Keeping the tag last with clearer wording, which
helped little. Removing a copied tag from replies, which hides the misreading.
Aborting the model call on a cancel, or closing the response at once, which
leave a charged call unmetered. Freeing a session with a budget before the cut
call is counted: six cancels spent $5.40 of a $1.00 budget. Letting every cut
call of a request finish behind the next turn: twenty cancels in four requests
left 24 calls open and took $0.92 of credit to -$11.08. Waiting for an answer's
debit before the next queued turn: it adds a ledger write to every hand-over.

**Consequences:** The compaction transcript is one JSON object per item. As
plain lines, a line break in a message could forge a line under another name,
and four models of four wrote it into the summary as said by that person.
Anything Rally adds to a person's message goes before their
words. `load` returns turn and message ids in `turnStarts` and `requeued`
([session-store.md](session-store.md#changelog)). A turn does not see a
question asked after it until that question's own turn.

Shipped in [#1768](https://github.com/juno-ai-labs/avalon/pull/1768).

### 2026-12-17 — The server is a fetch handler with ports

Rally is an API ([PRD](PRDs/2026-12-17_multi-person-agent-api/prd.md)). The
server is a fetch handler with ports rather than Durable Objects, because
Durable Object start time (1 to 2 seconds) is too slow for a developer calling
an API. A turn runs inside the request that started it, so
nothing runs between requests and a dropped request leaves an interrupted
turn rather than one that resumes. Rejected: a hosted loop that survives the
request, which needs a runtime that outlives it and is what Durable Objects
were for. A future change that adds background work has to answer where it
runs without one.

The stateless response reports every field the Open Responses schema
requires, because the compliance suite (acceptance 14) rejected the first
version for leaving out the echoed settings and the token details. Rejected:
reading the settings back from the upstream's final response, which a
`rally:no_reply` result never has; echoing the request with the Responses
defaults gives every result one source.

The room preamble is sent in parts, each only once the conversation needs it,
because an API's prompt is paid for by every developer's every call. And
after the December 2026 statements that AI models had found weaknesses in
some public-key cryptography (not in NIST's post-quantum standards), Node
22.20 became the minimum, so every Node hop offers post-quantum key exchange;
rejecting peers that cannot do it was rejected, because MCP servers are any
host.

A model call is read to its end even when the caller leaves, because
aborting it with the caller left calls the upstream had already charged
unmetered; cancelling would save only the tokens not yet written. Every
route's promise, not only a stream's tail, goes to `waitUntil`, because on
Workers a JSON request's work may be cancelled once its caller disconnects;
the 30-second ceiling Workers puts on that work is a known gap left to the
team. An upstream 400, 404, 413 or 422 became a 400 `upstream_rejected`,
because once the provider's prose was dropped a bad model id read as a 502
the OpenAI SDK retried, paying the addressing decision again each time. Streams
carry no Rally event type, because the OpenAI SDK's stream helper threw on
the one they had. Review also found that `allowed_tools` was enforced only
when listing, that tool outputs and display names could forge a trailer, and
that a steer or cancel on a one-step turn was lost; calls are now checked
against the credential's own entry, outputs and tag JSON are escaped, and a
turn reads once more before it is settled. A third review found that a turn
cancelled while waiting left calls with no output, which the upstream refuses
on every later turn, so the cancelling write now answers them; and that an
upstream numbering call ids per response broke a turn's second call, so
calls are keyed by ids Rally mints. A queued turn handed to a request whose
caller had left lapsed to `interrupted` unanswered, so such a release now
holds the queue for the next request. A fourth review found budgets summed
and compared as float dollars, which stop a turn early or late at the limit,
so money is whole micro-dollars from one conversion (`costToMicro`, owned by
the server and imported by the platform, rather than one per package) and
the wire converts at the edge; a missing upstream cost read as a free call,
so it is flagged to the usage port and logged instead (a priced estimate was
not invented: that is the platform's decision); and a turn that kept the
budget it loaded, so it now refreshes the limit from each append and each
renewal, and the release decides the budget from the store alone; a turn
stopped at a limit raised after its last append failed though its answer
was whole, so the last renewal re-checks it. That review also found a steer
sent after a cancel joined the cancelled turn and was never answered, so a
steer joins only a turn not cancelled; a program's calls whose `parent_id`
named the upstream's reusable call id, so it is now the program's own id
(see [code-mode.md](code-mode.md)); a cancelled turn about to wait, released after its caller left, handing the
queue to that dead request, so that release holds it too; and a tool
conflict on a session update reported on a stored participant's tool, so
stored tools are checked first and the message says the other definition is
elsewhere in the session. Anything that adds cost must add `costToMicro` of
it, never dollars.

A latency review found work every request repeated that depends only on the
deployment, and work done in sequence that need not be. The configured API
keys were hashed and the credential key imported on every request; both are
now kept per isolate by the value they came from, which is pure and
request-independent, so it is not the caching layer the seed-stage rule
forbids. Reading the body beside authentication was rejected: Workers accept
a 100 MB body in a 128 MB isolate, so anyone without a key could make Rally
hold large bodies, for microseconds saved. The named zod import put
every locale in each Worker, half its size and parsed on every cold start,
so packages import the namespace. `readSse` rescanned an event's whole
buffer on every chunk, 250 ms for a 1 MB event at 1.4 KB chunks, so it now
searches each chunk once, 9 ms. A change here must keep any per-isolate
memo keyed by the value it came from, so a rotated secret takes effect on
the next request.

The same review counted round trips to the database. A session turn on the
hosted platform sent nine statements before its model call and opened seven
connections on Workers, three before its first byte; a create sent six to
nine and then read the whole session back. The store's writes became one
statement each after their lock (see
[session-store.md](session-store.md)), a create is answered from its input,
and management routes read the session without its transcript. The founder
chose one connection per request on Workers, so `requestScope` was added
as a port rather than the store reaching for request state: the server
already knows when a request's last `waitUntil` work settles, and
AsyncLocalStorage would tie the server to runtimes that have it. On Node the
founder chose a pool that keeps a connection 5 minutes and upstream
keep-alive of 60 seconds. Acceptance 9 now counts statements, because it
passed whether an append cost two round trips or eight. Rejected: pg's
pipelining, unverified on Hyperdrive.

Sessions compact. The design said they would, and `load` already read from
the last `session.compaction`, but nothing wrote one, so a long session grew
until every turn overflowed the model's context and failed. The founder chose
the trigger: a share of the model's context window (`compactAt`), shipped
unset so the team sets the number. A share scales with each model's window;
the founder's further reasoning, and the alternatives weighed, were not
recorded. The check sits after the answer, before release, because the
first byte is the latency that matters and the lease must fence the write.
The window comes from OpenRouter's single-model catalog entry rather than
the full model list,
which is near a megabyte per check; no cache, by the seed-stage rule. A
session's tail keeps what a queued turn still owes and each function call
with its output, because in a session such a message can sit before another
turn's answer, and the stateless rule alone would have summarized it away.
Anything changing this must keep the compaction off the first byte's path
and keep `from_sequence` covering everything stored after the read it
summarized.

The latency review then counted what a turn with tools waits on. Listing an
entry's tools ran on the first byte's path, one server after another (1.3 s
for four); the steps' calls ran one at a time, each with four store round
trips and its own append; each call's handshake waited for the call; the
turn's tail made three writes after the answer; the compaction, its lookup
and the answer's debit ran before the turn's end; and nothing bounded an MCP
server that never answered. So lists are warmed at create and join and taken
at the load beside the decision; a step's calls run together with one append
in call order, so `beforeToolCall` became concurrent (a contract change); a
call's receipt starts beside its credential read and settles in that
append; the handshake starts as the model announces the call; the answer is
stored by the release; compaction runs after the release, fenced by the
latest compaction its read saw since no lease remains; and the founder set
an MCP timeout of 30 seconds, the 200 at the upstream's headers, and the
answer's debit after `response.completed`. Measured with the store's writes made
one statement (above): a turn with no tools went from 23 statements to 13,
and one with a step of three MCP calls from 59 to 25. Rejected: overlapping the addressing
decision's debit with the answer call (the founder kept it before), and
caching an MCP session id across turns, a design change. Anything changing
this must keep a step's items in call order, every call metered once, and
the compaction write fenced. The live run on the founder's testing models
(DeepSeek V4.1 Flash, GPT-6.1 Terra, Gemini 4 Neon) then found a queued
turn's model input ending with the earlier turn's answer, which Gemini
refuses; a turn now reads the items in the order they could have been read
(above), for its own turn and every later one. Rejected: storing a queued
message after the answer it waited on, which would give up storing a
message and its turn together; and moving only the current turn's message,
which left later turns reading the earlier answer as a reply to it.

Self-hosters asked to run Rally without Cloudflare. Hyperdrive was the only
way the Worker found its database, so `postgresUrl` makes it one choice
beside a direct `DATABASE_URL`, preferred when bound because it saves the
connection round trips. A root `Dockerfile` builds the Node entry for any
container host, applying migrations at start since the migration runner
takes a lock. Node had dropped every `waitUntil` (`ctx` was absent), so a
deferred debit or connection close ran only by luck; `serveNode` now gives
one and `drainNode` waits for it on shutdown. Rejected: a shutdown deadline
in Rally, which would be a guessed number, when every host already has a
grace period. Anything changing this must keep deferred work awaited before
a Node process exits.

MCP connections on Node go through a `fetchMcp` port, and the self-host entry
passes one that refuses a private resolved address, because the URL check
alone let a public name that resolves inward reach the deployment's own
network. The check runs in the connection's own lookup rather than in a
lookup before the request, because a name can resolve differently between
the two; only the dialed address is a guarantee. The port is generic so
Workers and other runtimes keep the runtime's `fetch`.

The server serves its own OpenAPI document and an RFC 9727 API catalog,
because agents and code that discover an API look for those two paths before
any prose. The document is built from the schemas on first request rather
than bundled as JSON, which measured larger.
