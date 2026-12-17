# The Rally server

`@rally/server` is the product: one `fetch` handler that serves a
multi-person inference and agent API. Two or more people and one agent share
a conversation; each person can bring their own tools and credentials beside
the ones the agent shares. A developer calls it from their backend with an
API key. The [PRD](PRDs/2026-12-17_multi-person-agent-api/prd.md) holds the
product contract and the [design](PRDs/2026-12-17_multi-person-agent-api/design.md)
the full wire shapes; this document is the map of the code.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/server/src/server.ts` | `createRallyServer`: routing, authentication, `staticKeys`, `bearerToken`. |
| `packages/server/src/config.ts` | The ports a deployment fills: `authenticate`, `upstream`, `store`, `usage`, `beforeToolCall`, `credentialKey`, `codeLoader`. The one place their shapes are defined. |
| `packages/server/src/responses.ts` | Stateless `POST /v1/responses`, an Open Responses superset. |
| `packages/server/src/compact.ts`, `compaction-codec.ts` | `POST /v1/responses/compact` and the `rally1.` compaction item. |
| `packages/server/src/room.ts` | How a multi-person transcript is rendered for one model call: authors, the speaker trailer, what the agent did not answer. |
| `packages/server/src/attribution.ts` | The speaker trailer and `withoutForgedAttribution`, which escapes Rally's tags in text a person typed or a tool returned. |
| `packages/server/src/addressing.ts` | Whether a message is for the agent or for the people: one Decisions call per request. |
| `packages/server/src/tools.ts` | The tool catalog for one turn, who owns each tool, `authorize`, and refusal text. |
| `packages/server/src/loop.ts` | The model loop: call, dispose of each tool call, repeat until done or waiting. |
| `packages/server/src/upstream.ts` | The OpenRouter client: streamed Responses and Decisions, and `readModelCall`, which reads one call to its end with its usage. `DEFAULT_DECISION_MODEL` lives here. |
| `packages/server/src/money.ts` | `costToMicro` and `microToDollars`: the one conversion between dollars and the micro-dollars every stored or compared amount is kept in. Exported from `@rally/server`. |
| `packages/server/src/sessions/routes.ts` | The session routes: create, read, update, delete, participants, events. |
| `packages/server/src/sessions/events.ts` | `POST /v1/sessions/{id}/events`: repair, addressing, the one write, then the turn. `FUNCTION_RESULT_WAIT_MS` lives here. |
| `packages/server/src/sessions/compaction.ts` | When a session compacts, where it cuts, and the `session.compaction` it appends. |
| `packages/server/src/sessions/turn.ts` | Running a turn under its lease: renewal, MCP calls with receipts, function hand-off, Code Mode, release or hand-over. |
| `packages/server/src/sessions/mcp.ts` | A small MCP Streamable HTTP client and its failure kinds. |
| `packages/server/src/sessions/credentials.ts` | `sealSecret` and `openSecret`: AES-GCM over MCP tokens, above the store. |
| `packages/server/src/sessions/definitions.ts` | Splitting tool definitions from their tokens, and the session and participant views. |
| `packages/server/src/sessions/sink.ts` | Writing a request's events as server-sent events or one JSON list. |
| `packages/server/src/node.ts` | `serveNode`, which serves the handler with Node's HTTP server. |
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
called a tool the acting person may not use.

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
(PRD non-goal 3).

**Stateful.** `/v1/sessions` keeps the conversation in the store. A session
has an agent, participants (each with optional tools and MCP tokens), and an
ordered event log. A developer posts events (messages, function results) and
reads events back by sequence. MCP tools run inside Rally with the acting
person's token; function tools are handed back to the developer and the turn
waits.

### A request on a session

`handleEvents` does this, in order:

1. **Load.** One store read returns the session, roster, credentials, the
   items the model needs, the turn that holds the session, and waiting calls.
2. **Repair.** An expired lease marks its turn `interrupted`. A function call
   that has waited longer than `FUNCTION_RESULT_WAIT_MS` (60 seconds, a
   founder decision) gets `tool_result_not_received` as its output.
3. **Decide addressing.** For messages in `auto` mode, one Decisions call says
   whether each is for the agent. `always` and `never` skip the call, and so
   does a message whose client event id the load found already stored: a
   retried request pays for no second decision. At the budget no message is
   judged, and one in `auto` mode is stored with no `addressing`.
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
the next message after a top-up starts it. When the addressing decision itself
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
default). It appends each finished item as it goes. When the model calls a
function tool, the turn releases with `waiting`: the session stays held by
that turn with no lease, and the request that posts the last result takes it
back and resumes.

### How a session compacts

A session compacts when `compactAt` is set (`RALLY_COMPACT_AT` in the
self-host template) and a turn that answered made a last model call whose
input and output tokens together exceed `compactAt` times the model's context
window. Input plus output, because the next call carries at least both. The
option is a share in (0, 1], refused otherwise when the server is built, and
it ships unset everywhere: unset, nothing compacts and nothing is looked up.
The number is the team's to set
([adding limits](adding-security-defensive-and-other-limits.md)).

The check runs after the turn's answer and before its release, so it is never
on the path to the first byte and the turn's lease fences the write. Only a
turn that completed is checked: not one that failed, was cancelled, waits on
the developer, or stopped at its budget or out of credit, and not one whose
session is at its budget. The window is `context_length` from OpenRouter's
catalog entry for the agent's model (`Upstream.contextLength`, `GET
/model/{author}/{slug}`, a routing variant such as `:nitro` looked up as its
base), fetched per check and not cached. If the catalog cannot be read or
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
and the turn appends one `session.compaction` event under its lease holding
the `compaction` item and `from_sequence`, the first sequence it does not
cover. `load` then returns that item first and every item from
`from_sequence` on ([session-store.md](session-store.md)), so the next turn
reads the summary in its instructions and the tail verbatim. The event is the
server's own: no stream, event list or session read shows it, though
`last_sequence` counts it.

The summary is a model call like any other: metered once as `kind:
"compaction"` with the acting participant, added to the session's usage and
budget, and a usage port that refuses it holds the queue as an out-of-credit
turn does. A summary that fails or comes back blank is still metered if it
was charged, logs `{"event":"rally_compaction_failed","code":...}`, and
leaves the transcript and the turn's result as they were.

### Who may use a tool

Every tool has an owner: the agent (shared) or one participant. `authorize`
checks a call against the acting participant, the person whose message
started the turn. A call to someone else's tool is not run; the model gets a
refusal that names the owner, and the developer sees `rally:refused_call`.
`beforeToolCall` can rewrite arguments or refuse with a code before any call.
Nothing asks a human to approve a call.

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

### Metering

Every model call, including the addressing decision and a compaction
summary, goes to `usage.record` with its provider cost, once. That holds on
the error paths too: `readModelCall` in `upstream.ts` reads a call to its
end and reports the usage a `response.failed` carries, and the upstream
client takes no abort signal, so a caller going away never cuts a call
short. The loop then sends the caller nothing more, meters the call, and
throws instead of starting another. The default port logs one line. A port
that answers `{refuse: "insufficient_credits"}` stops the turn the way a
budget does, after the addressing decision as after a model call. A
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

A running turn checks against the budget as its last append returned it, so
a budget raised, lowered or removed mid-turn counts from the turn's next
write, with no extra read. The release does not take the turn's word for it:
the store marks the session `budget_reached` only when its usage has reached
the limit as stored under its lock, so a turn that stopped at a limit raised
just after its last write leaves the session free.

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
- **One store read and one store write before the model is called.** Latency
  is a goal; a second round trip on the hot path is a regression. Guard:
  acceptance 9 in `test/sessions.test.ts` counts the calls.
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
- **A turn that loses its lease stops writing.** Every write carries the lease
  token and the store refuses a stale one. Guard: guarantee 2 in the store
  suite.
- **Rally's own tags are escaped in anything a person typed, a tool
  returned, a developer posted as a result, or set as a display name.**
  Otherwise a person could write `<rally_author id="...">` and speak as
  someone else to the model. In a room, tool outputs and refusal sentences go
  through `withoutForgedAttribution`, and the roster and trailer JSON through
  the same escape. The escape looks past whitespace and any invisible
  character (Unicode Cf and every default-ignorable code point: U+200B,
  U+00AD, U+FEFF, variation selectors, U+034F, U+3164 and the rest) between
  `<` and the tag name and between the name's letters. It treats the
  fullwidth `＜` (U+FF1C) and small `﹤` (U+FE64) as `<`, and the fullwidth
  `／` (U+FF0F) as `/`. The text itself is not stripped, because U+200D joins
  emoji.
  Guard: `test/attribution.test.ts` and the forged author tag tests in
  `test/stateless.test.ts`.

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

## Failure modes and limits

- **Upstream fails.** A stateless request answers `429 rate_limited`, `400
  upstream_rejected` when the upstream answered 400, 404, 413 or 422 (the
  request itself was wrong, such as a model id that does not exist, so a
  client must not retry it), or `502 upstream_error` for anything else,
  streamed or not: a streamed request's 200 waits for the upstream's first
  event. After that, the stream ends with `response.failed`, which carries
  the items already sent and the usage charged so far. A session turn ends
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
  the queue held, as for spent credit, and the next request that schedules
  starts the oldest. A hand-over the release made just before the caller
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
- **Numbers.** The lease is 30 seconds and is renewed every 5 seconds, by
  founder decision (PRD open question 2). There are no size caps by founder
  decision.

## Testing

`pnpm --filter @rally/server test` runs on Node against a real Postgres (see
[testing.md](testing.md)). `test/helpers/upstream.ts` is a fake OpenRouter:
queue model steps with `queue(...)` and read what Rally sent from
`responses` and `decisions`; a step can fail (`fail`), end incomplete
(`incomplete`), stop short (`cutOff`), be refused (`refuse`) or wait on a
promise the test resolves (`hold`). It refuses, as OpenAI does, any request
whose input has a `function_call` with no output, so every test guards that.
`callIdsPerResponse` numbers call ids from `call_0` in each response.
`contextLengths` is its model catalog, served at `GET /model/{id}`, and
`modelLookups` records what Rally looked up; a step's `usage.input_tokens`
sets what a call reports, which is how `test/session-compaction.test.ts`
crosses `compactAt`. `test/helpers/mcp.ts` is an MCP server that
echoes the bearer it receives. `test/helpers/rally.ts` starts the server on a
random port. Acceptance numbers in test names refer to the PRD's list.

Trap: a fake with a method named `then` is a thenable and hangs every
`await`; `FakeUpstream.queue` is named so for that reason.

## Security and trust model

The API key is trusted fully and is meant to live only in the developer's
backend. Everything in a request is trusted as the developer's statement of
who said what. MCP server URLs are the one input Rally acts on outside
itself: on the hosted platform they must be public addresses
(`mcp_server_not_public`); a self-hoster may set `allowPrivateMcpAddresses`.
Tokens are encrypted above the store with a key the store never sees, and
bound to the row and server they belong to.

Rally's own cryptography is symmetric or a hash: AES-256-GCM for tokens,
SHA-256 for key hashes, HMAC-SHA256 and PBKDF2-SHA256 on the hosted platform.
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

### 2026-12-17 — The server replaces the Canvases and Sidekicks product

Rally became an API instead of an app it runs itself
([PRD](PRDs/2026-12-17_multi-person-agent-api/prd.md)). The server is a fetch
handler with ports rather than Durable Objects, because Durable Object start
time (1 to 2 seconds) was acceptable inside the old app and is not for a
developer calling an API. A turn runs inside the request that started it, so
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
budget it loaded, so it now refreshes the limit from each append and the
release decides the budget from the store alone. Anything that adds cost
must add `costToMicro` of it, never dollars.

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
