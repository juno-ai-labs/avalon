# Multi-person agent API

> Created 2026-12-17.
>
> Rally stops being an app and becomes an open source API server: inference
> and agent sessions for conversations with two or more people and one agent.
> Anyone can run it. Juno also hosts it, as the way to market and to fund the
> work. Wire shapes, self-host ports and the repository map are in [`design.md`](design.md). Provider research, the audit of this
> repository and its history are in [`research.md`](research.md). This PRD
> replaces the standing contract,
> [the Rally implementation brief](../2026-08-05_avalon-implementation-brief/prd.md).

## Summary

A developer building a chat product where several people talk to one agent
gets an API that understands the room. They tell Rally who is present and who
said each message. Rally tells the model, stays silent when people talk to
each other, lets each person bring their own tools next to the shared ones,
and runs a tool only for the person whose message asked for it. No other
inference or agent API does this: each of OpenRouter, OpenAI, Anthropic and
xAI assumes one human per conversation.

The API has two shapes. A **stateless** one, `POST /v1/responses`, follows the
Open Responses format that OpenRouter, OpenAI and xAI share: the developer
holds the transcript and runs the tools, and can ask Rally to shorten a long
transcript without losing who said what. A **stateful** one, sessions, follows
the session-and-events shape of OpenAI's Agents API and Anthropic's Managed
Agents: Rally holds the transcript, runs the loop, calls MCP servers with
tokens the developer supplies, and hands function calls back.

The product is the open source server. Anyone can run it on Cloudflare
Workers or another server runtime, with their own database and their own
OpenRouter key. Juno also runs it as a hosted platform, which is how the
server reaches developers and what pays for the work, and charges an 8% fee
when a developer buys credits. A session is rows in a database and a turn runs inside the
request that started it, so no request waits for a per-session process to
start. The Canvases and Sidekicks product, its desktop, browser and mobile
apps, and its connectors are deleted.

## Motivation

**The product did not find a market, and the part that is hard to build has
no other way out.** This repository has been through four product shapes
since 2026-07-31 ([research](research.md#timeline)). The last pivot's merge
(`128d42bae`) says the Channels and Threads product "failed to win market
interest". Through each shape one thing kept being rebuilt and kept working:
several people and one agent in one conversation, where each person's turn
runs with that person's authority. Today it is reachable only through Rally's
own apps.

**No provider offers it.** The research read each provider's live
documentation on 2026-12-17:

- No Responses message item has an author. OpenAI dropped `name` when it
  moved from Chat Completions to Responses.
- Each API takes one end-user id per request (`safety_identifier`).
- OpenAI's and Anthropic's session APIs hold one credential per MCP server
  per session. Anthropic's rule is "the first vault with a match wins", so
  with two people's vaults attached every Gmail call uses the first person's
  token, whoever asked.
- xAI's Agent SDK has the right rule (an individual connection's calls run
  "as the signed-in person whose message started the turn") but only for its
  own account connectors, only on its own hosting, and it refuses requests
  made with an API key. A developer's backend cannot use it for its own
  users.

**A developer who wants this today builds it.** They prefix names onto
message text, keep a table of whose token goes with which call, write their
own rule for when the agent should stay quiet, and learn the lessons this
repository's changelogs record
([research](research.md#lessons-the-changelogs-record)): authority belongs to
a message and never to a session, and a message the agent ignored must still
be visible to it later.

**What is not known.** No customer request, interview or measurement for this
API is recorded in this repository. The decision to make Rally an API is the
founder's, given on 2026-12-17. This PRD records that decision and the
reasoning above; it does not claim demand evidence it does not have. The
first evidence will be whether developers send requests.

## Goals

1. A developer who points the OpenAI SDK at Rally's base URL and sends a
   Responses request with no Rally field gets a correct reply, with function
   tools, streaming and exact cost. `POST /v1/responses/compact` shortens a
   transcript and keeps each speaker's name on what they said.
2. In both shapes a developer names the people in the conversation and the
   author of each message, and the model is told who said what in a form a
   participant cannot forge.
3. When a message is one person talking to another, the agent does not
   reply, the result says so, and the message stays in the transcript the
   agent reads later. The developer can force a reply or suppress one.
4. Each participant has their own tools next to the shared ones. A personal
   tool runs only in a turn started by its owner's message. Every tool call
   reports the participant it acted for.
5. In a session, Rally holds the transcript and runs the loop. It calls MCP
   servers with tokens the developer supplies, per participant or shared, and
   hands function calls to the developer's backend. People keep writing to
   the session while a tool call is waiting.
6. In a session, an agent can use Code Mode: it writes a program that calls
   the session's tools, several at once where it chooses, with the same
   authority as a direct call. MCP tools are called by Rally; function tools
   are handed to the developer's backend together.
7. A developer chooses the conversation model and the decision model that
   judges addressing. Both run through OpenRouter.
8. Every response and every turn reports its cost in US dollars and the
   participant it is attributed to.
9. On the hosted platform a developer signs up, creates an API key, buys
   credits and sees their balance and usage. Juno's revenue is an 8% fee on the
   credit purchase. Inference is debited at provider cost.
10. A self-hoster runs the same server from a short entry file, on
    Cloudflare Workers or another runtime that serves `fetch`, with their own
    key check, upstream key, database and usage sink, and takes upgrades with
    a package update.
11. A session costs nothing to start or wake. Before the conversation model
    is called, a turn makes one read and one small write to the store, and
    starts no per-session process. Addressing is decided before the write,
    so the message and its turn are stored together.
12. The repository contains the API, its hosted platform and nothing of the
    old product. Every package is under one dual licence: AGPL-3.0 or
    commercial.

## Non-goals

1. **Rally's own end-user apps.** The desktop, browser and mobile clients,
   Canvases, Sidekicks, Activity and Organizations as a product are removed.
   Rejected: this is the pivot.
2. **First-party connectors and Rally-run OAuth.** No Gmail, Slack, GitHub,
   Linear or Notion adapter, and Rally never sends a person through a consent
   screen. The developer supplies an MCP server URL and a token. Rejected for
   now: OpenAI deprecated its own connector catalogue for the same reason,
   and a generic door serves every provider.
3. **Participants connecting to Rally directly.** No browser tokens, no
   WebSocket for end users. Every request comes from the developer's backend
   with the developer's key. Deferred: signed participant tokens can be added
   when a developer needs clients to stream without a relay.
4. **A per-call tool approval pause.** Rally does not stop a tool call to
   wait for a person to approve it. Deferred. The reasoning is in key design
   decision 9.
5. **Artifacts, schedules, sandboxes, memory, background agents and
   structured elicitation.** Deferred. They may return as hosted tools a
   developer turns on in a session's tool list.
6. **MCP and Code Mode in the stateless shape.** Stateless requests take
   function tools only. Deferred. In a session Rally runs a JavaScript
   runtime and keeps the turn's state, so it can run a program, call MCP
   servers from it, and hold it while the developer answers a function call.
   A stateless request has nowhere to keep a credential or a program's
   receipts.
7. **Bring your own model key on the hosted platform.** Deferred. Self-hosters
   always use their own upstream key.
8. **A markup on tokens.** Rejected. The fee is on credit purchases, as at
   OpenRouter.
9. **Stored, versioned agent definitions.** An agent is sent inline with the
   request or the session. Deferred.
10. **Chat Completions and Anthropic Messages surfaces.** Deferred. Responses
    is where OpenRouter, OpenAI and xAI send new work.
11. **Webhooks.** Deferred. A request that sends an event can stream what
    follows, which covers a backend that cannot hold a connection open.
12. **Listing or searching sessions, projects under an account, per-key
    spend limits.** Deferred. The developer created each session and holds
    its id.
13. **Delegation as its own grant.** A person "lending" an account to the
    agent is not a concept. The developer puts that tool on the agent, where
    it is shared. Rejected for this version: the developer is trusted and
    already decides who shares what.
14. **Turns that outlive their request.** A turn runs inside the request
    that started it and stops if that request drops. No background mode.
    Deferred: it needs a queue and a way to carry output to a caller who is
    no longer connected.
15. **A live stream for observers of a session.** Only the request running a
    turn receives text as it is written. Anyone else reads finished items by
    cursor. Deferred: participants never connect to Rally, and the
    developer's backend already relays to its own clients.
16. **Presence, read state, mentions, notifications, message editing.**
    Rejected. These belong to the developer's product.
17. **More than one agent in a conversation.** Deferred.
18. **Forking a session, or merging two.** Deferred. The retired Breakouts
    design is the starting point
    ([research](research.md#deleted-or-reduced-ranked-by-value-to-the-api)).
19. **Moving the old product's Canvases and Sidekicks to the API.**
    Rejected. The founder stated on 2026-12-17 that the old product has no
    customers, so nothing is moved, exported or kept.
20. **Charging for Code Mode.** Deferred. Each program loads a Dynamic Worker
    that Cloudflare bills; Juno carries that cost in this version.
21. **Compaction inside a stateless request.** `context_management` on
    `POST /v1/responses` is rejected by name. Deferred: OpenRouter offers it
    for OpenAI models only, and the developer can call the compact endpoint.
22. **A list of allowed models.** Rejected. Any OpenRouter model id is
    passed through, and a model that cannot do the job fails with the
    upstream's error.
23. **Size caps.** No limit on the roster, the request body or the tool list
    in this version. Deferred until something fails for want of one.

## Product behavior

The user of this product is a developer. The surfaces are two HTTP APIs, a
hosted console, and a package a self-hoster deploys. [`design.md`](design.md)
has every field; this section is the behavior to build against.

### Vocabulary

| Word | Meaning |
| --- | --- |
| **Account** | Who pays on the hosted platform. Holds API keys and a credit balance. |
| **Participant** | A person in a conversation, named by an id the developer chooses. Rally stores no user accounts. |
| **Agent** | The model, instructions, tools and addressing settings, sent inline. |
| **Shared tool** | A tool listed on the agent. Any turn may use it. |
| **Personal tool** | A tool listed on a participant. Only a turn that acts for that participant may use it. |
| **Turn** | One run of the agent, started by one message. |
| **Acting participant** | The author of the message that started a turn. Tool calls in the turn act for this person. |
| **Addressing** | The decision whether a message expects the agent to act. |
| **Session** | A stored conversation: participants, transcript, credentials and turns. |

### The stateless shape: `POST /v1/responses`

A request with no Rally field behaves as the same request does at OpenRouter:
items in, items out, function tools returned to the caller, the OpenAI
Responses streaming events, and `usage.cost`. `store: true`,
`previous_response_id` and any non-function tool are rejected with a 400 that
names the field and points to sessions. `model` is any OpenRouter model id;
Rally keeps no list of its own.

Rally adds four things, each optional:

1. **`participants`** on the request: the people in the room. Each has an
   `id`, a `name`, and optionally their own `instructions` and `tools`.
2. **`author`** on a user message item: the id of the participant who said
   it.
3. **`addressing`** on the request: `mode` is `auto`, `always` or `never`,
   with an optional decision `model` and the `agent_name` people use.
4. **`on_behalf_of`** on each `function_call` item Rally returns: the acting
   participant's id.

**Who the turn acts for.** Rally looks at the user messages after the last
output item in `input`. The acting participant is the author of the newest
one addressed to the agent. A developer who wants one turn per message sends
one request per message. When the request continues a turn, because its
last item is the output of a function call, the turn still acts for the
participant named in that call's `on_behalf_of`, whoever has spoken since.

**When the agent stays silent.** With two or more participants and
`mode: "auto"` (the default in that case), Rally asks the decision model who
is expected to act. If no trailing message is for the agent, the response
completes with one output item, `{"type": "rally:no_reply"}`, and no model
call is made. The developer appends output to their transcript as usual, so
the item travels with it. On a later request Rally reads it and tells the
model those messages were said to the room and not to the agent. With fewer
than two participants the default is `always`, which skips the decision.

**The override.** `mode: "always"` makes the agent reply without asking the
decision model. `mode: "never"` returns `rally:no_reply` without asking. A
developer whose interface has an explicit mention sends `always` for a
mention and `never` otherwise, and pays for no decisions.

**Personal tools.** The model sees every tool in the room, shared and
personal, on every turn. When it calls a personal tool in a turn that acts
for someone else, Rally does not return the call to the developer. It answers
the call itself with a refusal that names the owner, and the model tells the
room. The output carries a `rally:refused_call` item in its place, which is
not a `function_call`, so no client loop runs it. When the acting participant owns the tool, the `function_call` item is
returned with `on_behalf_of` set, and the developer runs it as that person.

**Compacting.** `POST /v1/responses/compact` takes `model`, `input`,
`instructions` and `participants`, and returns a shorter `input` to use from
then on. Rally asks the named model for a summary that keeps each speaker's
name on what they said and asked for, and marks what was said to the room and
not to the agent. The result is one `compaction` item followed, unchanged, by
whatever in the input was still waiting for the agent: user messages after
the last output item, with their authors, and any function call with no
output yet. So the rule for who a turn acts for gives the same answer before
and after. The developer replaces their transcript with the result and
appends to it as usual. The call costs one model call and reports its
`usage`.

**States.** A response ends `completed` (a reply, or `rally:no_reply`),
`completed` with `function_call` items the developer must answer, `failed`
with the upstream's error, or is refused before any work with 400 (naming
the field), 401, 402 (no credit) or 429.

### The stateful shape: sessions

| Action | Request |
| --- | --- |
| Create a session | `POST /v1/sessions` with `agent`, `participants`, optional `items` and `budget` |
| Read it | `GET /v1/sessions/{id}` |
| Change the agent or budget | `POST /v1/sessions/{id}` |
| Delete it and its credentials | `DELETE /v1/sessions/{id}` |
| Add or update a participant, their tools and tokens | `PUT /v1/sessions/{id}/participants/{participant_id}` |
| Remove a participant | `DELETE /v1/sessions/{id}/participants/{participant_id}` |
| Send events | `POST /v1/sessions/{id}/events` with `{"events": [...]}` |
| List events | `GET /v1/sessions/{id}/events?after=<sequence>` |

**Creating.** The developer sends the agent inline. `items` may seed the
session with an existing transcript, for example one built up in the
stateless shape; seeded items are marked as imported and Rally does not claim
to have run them. The session copies the agent. A later change to the agent
applies to turns that start after it; a running turn keeps the copy it began
with.

**Sending a message.** The developer posts a `session.input.message` event
with the participant's id as `author`. Rally decides addressing as in the
stateless shape, then in one write appends the message with the next
sequence number and starts or queues its turn. A message is accepted only
with its turn, so turns run in the order of their messages. Each message may carry its own `reply` of `auto`, `always` or `never`.

- If the message is for people, Rally appends a `rally:no_reply` item and
  starts nothing. The message is stored without waiting for a running turn.
- If it is for the agent and no turn is running, a turn starts with the
  author as the acting participant.
- If a turn is running, the message is stored, its own turn is queued,
  acting for its own author, and the request returns at once saying so. The
  request that is running the current turn runs the queued one next and
  carries its events. The one exception is `delivery: "steer"`: a message
  from the acting participant of the running turn joins that turn at its next
  step. A steer from anyone else is queued, and the event Rally emits says
  so.

**Tools in a session.** Three kinds, on the agent or on a participant:

- `function`: Rally emits the call with `on_behalf_of`, the session's status
  becomes `requires_action`, and the request ends. The developer posts a
  `session.input.tool_result`, and that request carries the turn on. Nothing
  runs while Rally waits. People can keep sending messages meanwhile.
  People-to-people messages are appended at once; messages for the agent
  queue behind the waiting turn. Rally waits 60 seconds for each result. A
  result posted later is refused: the model is told that no result arrived,
  and the turn carries on. Rally has no timer, so it gives up at the first
  events request after the 60 seconds, not at the instant they end. A
  developer whose tool failed posts a result with `is_error` and does not
  leave the call to run out.
- `mcp`: Rally calls the server. A shared entry carries its own
  `authorization`. A personal entry carries its owner's. Two participants may
  each bring the same server with their own token; the model sees one server,
  and each call uses the acting participant's token. A developer may also
  list the server on the agent with a shared token; then a participant with
  their own entry uses theirs and everyone else uses the shared one. Rally
  never uses another participant's token. If neither the acting participant
  nor the agent has an entry for that server, the call is refused by name.
  Each call's item says whether it used a personal or a shared credential.
- `rally:code`: Code Mode. The model writes a JavaScript program that calls
  the session's tools. Each call inside the program is authorized as a direct
  call would be. Rally makes a program's MCP calls itself. When a program
  calls function tools, Rally emits every call it is waiting on together, so
  the developer's backend can run them in parallel, and the program carries
  on when the results are posted.

**Tokens.** The developer does the OAuth and gives Rally the result. Rally
encrypts tokens at rest, never returns them, never writes them to the event
log, and deletes them when the participant is removed or the session is
deleted. Rally does not refresh a token. When an MCP server rejects one, the
call is refused by name, Rally emits `session.credential.rejected` with the
participant and server, and the developer `PUT`s a fresh token.

**Turns with no person.** A message with no `author` (a system or scheduled
prompt from the developer's backend) starts a turn with no acting
participant. Shared tools work. Personal tools refuse by name.

**Following a session.** A request that sends events gets back the events
that result. With `Accept: text/event-stream` they arrive as they happen,
text deltas included; without it they arrive together as JSON. The request
ends when the session is idle or waiting on the developer. If its turn was
queued behind another, it ends at once with `session.turn.queued`. Every
stored event has a sequence number, and `GET .../events?after=` returns what
a caller missed. Text deltas go only to the request that runs the turn and
are not stored.

**Which request carries a turn.** An events request can carry a turn it did
not start. The request that ends a turn runs the next queued one. The first
events request to arrive after a turn was interrupted, or after a function
call ran out of time, carries what was waiting, even when its own message was
for people. Its own events come first. Every request comes from the
developer's backend, so the events reach the same place either way.

**Stopping.** `session.input.cancel` stops the running turn, or a named one.
It takes effect at the turn's next step, not mid-token. Queued turns stay
queued.

**If the connection drops.** A turn stops when the request running it is
closed. What it had finished is stored. The next request that touches the
session reports the turn as `interrupted`, names any tool call whose outcome
is unknown, and runs whatever was queued behind it. Rally does not rerun an
interrupted turn by itself; the developer sends `session.input.respond`.

**Budget.** A session may carry a `budget` in US dollars, set by the
developer. When spend reaches it, the running turn stops, the session's
status becomes `budget_reached`, and new turns are refused until the
developer raises it. Messages between people are still accepted.

**States.** A session is `idle`, `in_progress`, `requires_action`,
`budget_reached` or `failed`. It accepts messages in every state except after
deletion. A deleted or unknown session returns 404. Posting an event twice
with the same client `id` appends it once. A session is kept until the
developer deletes it, however long it sits unused: it is rows in a database
and nothing runs for it.

### Money

Every response and every completed turn carries `usage` with token counts
and `cost` in US dollars, split into the conversation model's cost and the
decision model's cost. A turn's usage names its acting participant, and a
session reports totals per participant, so a developer can bill their own
users.

On the hosted platform an account holds prepaid credits. Juno's fee is 8% of
each purchase: a developer who pays $100.00 gets $92.00 of credit. Each model
call debits its provider cost. At a zero balance requests return 402 with
`insufficient_credits`, and a running turn stops as it does at a budget.
There is no bring-your-own-key and no per-token markup. Code Mode's runtime
is not charged in this version.

### The hosted console

The hosted platform is one deployment of the open source server, with Juno's
adapters for keys and credits. It adds no API behavior. A small web console lets a developer sign up, create and revoke API keys,
buy credits through Stripe Checkout, and read their balance and recent usage.
It has no conversation interface. States: no key yet (the page shows how to
make one), no credit (the page says requests will return 402), and Stripe
unavailable (purchase is disabled with the reason; keys and usage still
work).

### Self-hosting

This is the primary product. Everything the API does is in the server
package a self-hoster installs. A self-hoster installs one package and writes one entry file of about a
dozen lines: a call to `createRallyServer` and an export of its `fetch`
([design](design.md#the-factory)).

The server is a `fetch` handler and a store. There is no class to extend, no
method to override, and no Durable Object. Everything a self-hoster can
change is a plain function or object passed to `createRallyServer`: who may
call (`authenticate`), where models are (`upstream`), where sessions are kept
(`store`), where usage goes (`usage`), and a policy check before a tool call
(`beforeToolCall`). Only `authenticate` and `upstream` are required.

- The stateless endpoint needs no store.
- Sessions need a store. Rally ships one, for Postgres, and a test suite a
  self-hoster runs against a store of their own for any other database.
- The same handler and the same store run on Node, Bun or Deno.
- Code Mode needs Cloudflare's Worker Loader binding and is absent without
  it.

The hosted platform is built from the same package with its own adapters for
keys and credits, on the Postgres store. It uses no private door into the
server.

## Impact on the product contract

This PRD replaces the whole contract.
[The Rally implementation brief](../2026-08-05_avalon-implementation-brief/prd.md)
describes "an AI-native workplace" organized around Canvases and Sidekicks.
Every clause about Canvases, Sidekicks, Activity, Organizations as a visible
hierarchy, audiences, guests and the Electron shell is withdrawn. The first
implementing change rewrites the brief as the API's contract and rewrites the
Names, Platform and Tool execution sections of the agent rule sheet to match.

Three clauses carry over in new words:

- "Viewing does not create participation" becomes: a participant exists only
  because the developer named them.
- "The agent uses typed, authorized tools" becomes: the agent uses the tools
  the developer supplied, and each call is authorized against the acting
  participant.
- "Ordinary authorized external writes execute without a global approval
  gate, but every attempt is idempotent, visible, and audited" holds as
  written: no approval pause, every call an event in the session's log.

The impersonation clause ("can impersonate" with audit attribution to the
operator) becomes the whole trust model: the developer's key posts as any
participant, the participant is the author, and the key id is the audit
record.

## Decision log

### 2026-12-17 — A turn released after its caller left holds the queue for the next request

**Decided:** A session turn that reaches its release after the request
running it was closed hands the session to no queued turn. The session is
left free with its queue held, as it is when the account runs out of
credit, and the next request that schedules starts the oldest queued turn:
the next events POST, whatever it carries (a message for the people, a tool
result, a cancel), or a session update or participant removal that leaves
the session free. A turn that would have waited on the developer but is
settled cancelled at that release holds the queue the same way.

**Why:** A turn handed to the closed request would run for nobody and stop
at once, so its person would lose their answer, and the turn would hold the
session until its lease expired. The cost is that a queued turn waits for
the session's next request. Any alternatives weighed were not recorded.

**Changes:** Nothing in the agreed scope. A developer whose caller can
disconnect mid-turn should send the session's next request as usual; it
starts the held turn and streams its events.

### 2026-12-17 — A session compacts at a share of its model's context window, unset until the team sets it

**Decided:** A session compacts when a turn that answered made a last model
call whose input and output tokens exceed `compactAt` times the model's
context window, read from OpenRouter's catalog after the answer and before
the turn's release. `compactAt` is a share in (0, 1] and ships unset in the
server, the self-host template (`RALLY_COMPACT_AT`) and the hosted platform,
so nothing compacts until the team sets the number. The founder chose the
share of the context window; the number is left to the team as a defensive
limit.

**Why:** The design said sessions compact on their own, and `load` reads
from the last compaction, but nothing wrote one, so a long session grew
until its model's context overflowed and every turn failed, which breaks
goal 5 (in a session, Rally holds the transcript and runs the loop). The
check runs after the answer so goal 11's one read and one write before the
model is called still hold.

**Changes:** Nothing in the agreed scope; it settles how the design's
"Sessions compact ... on their own" happens. The summary is metered and
counts toward the session's budget like the addressing decision.

## Key design decisions

1. **Two shapes, each templated on what developers already use.** The
   stateless shape is Open Responses, which OpenRouter (the provider weighted
   most), OpenAI and xAI all serve. The stateful shape is sessions and
   events. Rejected: one wire for both, a Responses request with an optional
   conversation id. A room with several writers is not a request and a
   response: most messages between people want no response, two people send
   at once, and a turn that waits on a tool spans several requests.

2. **The stateful template is the session-and-events shape, with OpenAI's
   item vocabulary.** OpenAI's Agents API and Anthropic's Managed Agents are
   nearly the same design. Rally takes OpenAI's side where they differ,
   because its events carry Responses items, so a message, a function call
   and a tool result look the same in both of Rally's shapes and the harness
   already speaks Responses to OpenRouter. Rejected: Anthropic's event
   vocabulary (a second set of item shapes), and stateful Responses with
   `previous_response_id` (rejected under decision 1). Neither session API is
   a standard, so Rally resembles them and does not claim compatibility.

3. **Rally fields sit at the top level of a Responses request and on
   existing items; new item types carry the `rally:` prefix.** This is what
   Open Responses allows a superset to do, and what OpenRouter does with
   `provider` and `openrouter:` types. Rejected: nesting every Rally field
   under one `rally` object. It is safer against a future OpenAI field named
   `participants`, but it hides the product's main idea one level down. This
   is the cheaper choice to regret only while few developers depend on it.

4. **Silence is an item.** A people-only result is a `rally:no_reply` output
   item. The usual client loop appends output to input, so the developer
   keeps the fact with no extra work and Rally reads it back. Rejected: a
   response-level flag alone. The developer would have to remember, per
   message, that the agent had ignored it, and the history records what
   happens when the agent later cannot tell
   ([research](research.md#lessons-the-changelogs-record), lesson 2).

5. **Authority belongs to a message.** The acting participant is the author
   of the message that started the turn, in both shapes. Rejected: a session
   owner, a per-request `acting_participant` the developer sets freely, and
   letting the model choose whose account to use. The first was shipped and
   reversed on 2026-08-12. The last puts authority in the model's hands.

6. **A message from a second person never steers the first person's turn.**
   It queues as its own turn. Rejected: xAI's `preempt` and OpenAI's "a
   message mid-turn steers" as the default. Both assume one writer. This
   repository's history never settled whose authority a steered turn has, and
   queueing means the question does not arise.

7. **Tools live in two places, the agent or a participant, and nowhere
   else.** That one rule gives shared tools, personal tools, and two people
   bringing the same MCP server with different tokens. Rejected: xAI's
   `credentials: "individual" | "shared"` flag on a connection with tokens
   held elsewhere. It needs a second structure to hold each person's token; a
   tool on a participant already is that structure.

8. **The model sees every tool on every turn; a personal tool refuses by
   name.** Rejected: showing each turn only its speaker's tools. The tool
   list would change with each speaker and break the prompt cache on every
   turn, and the model could not tell a person that a colleague has the tool
   they need. This keeps rule 14 of the old product's `docs/agent-tools.md`
   (deleted with it; see git history): never hide a tool, refuse it by name.

9. **No approval pause; an explicit request for one is an error.** OpenAI and
   OpenRouter accept `require_approval` on an MCP tool and default it to
   `always`: the response stops with an approval request and the developer
   answers on the next call. Rally accepts the field so ported code parses,
   treats an absent value as `never`, and rejects `always` with a 400 that
   names the field. Rejected: honoring it (a pause in a shared room blocks
   everyone, and this product has never had one), and ignoring it silently
   (a developer who asked for a gate would get calls that run without one). A
   developer who needs a gate uses a function tool, which they run
   themselves, or `beforeToolCall` when self-hosting.

10. **The developer does OAuth and hands Rally tokens.** Rejected: vaults
    with server-side refresh, as OpenAI and Anthropic have. Refresh needs the
    client secret of each provider's OAuth app, which makes Rally a party to
    every integration. A rejected token is reported and the developer sends a
    new one.

11. **One upstream: OpenRouter, for both models.** Model ids are OpenRouter's.
    The addressing classifier moves from TypeSafe's own endpoint to
    OpenRouter's Decisions API, so one key serves both. The direct Azure
    route is removed. Any OpenRouter model id is accepted and Rally keeps no
    list: the founder ruled on 2026-12-17 that a developer who picks a model
    that cannot call tools owns that failure, and the upstream's error says
    what went wrong. Rejected: keeping several upstreams behind Rally's own
    model names (with no bring-your-own-key, a developer's model choice has
    to mean one thing), and a list of models Rally vouches for (a support
    promise nobody has asked for).

12. **No Durable Objects. A session is rows in a store, and a turn runs
    inside the request that started it.** The founder reports that creating
    and waking a Durable Object takes one to two seconds in production, well
    above what Cloudflare advertises. Rally's own app could work around
    that; a developer who times each request cannot. This was reported on
    2026-12-17 and no measurement of it is recorded in this repository. With
    rows in a store nothing is started per session: a turn is one read, the
    loop the stateless endpoint already runs, and appends. Rejected:
    - *One Durable Object per session*, the first draft of this PRD, for the
      startup cost above.
    - *Detached turns on a queue.* A queue delays the first token, and with
      no object there is nothing to carry text to a caller who is waiting.

    What this costs, and is accepted: a turn stops when its request drops
    (non-goal 14); only the request running a turn receives text deltas
    (non-goal 15); a caller far from the store's region pays one extra round
    trip per request; and the conversation object's lease, alarm and
    recovery are redesigned against a store, not reused.

13. **A self-hoster passes functions and a store to a factory; they do not
    extend a class.** `createRallyServer(config)` returns a `fetch` handler.
    The store is an interface with a published test suite and one shipped
    adapter, for Postgres. Rejected:
    - *Extending a base class*, as Cloudflare's `Agent` and PartyServer do.
      A subclass couples to protected internals, so every internal becomes
      public API. Cloudflare's own SDK is moving from inheritance to
      composition, and Mastra's storage class hierarchy forced custom stores
      to be rewritten at its 1.0.
    - *Postgres wired in with no interface.* A self-hoster with another
      database would have to fork the server. The interface costs one file
      and the test suite the Postgres adapter needs anyway.
    - *D1 as a second shipped store.* Ruled out by the founder on
      2026-12-17, after Durable Objects were. D1 runs on the same machinery,
      and whether it shares the startup cost was never measured here; no
      further reason was recorded. A self-hoster on Cloudflare uses Postgres
      through Hyperdrive.
    - *A template to fork.* Every fix becomes a merge.

    The evidence is in
    [research](research.md#how-comparable-servers-and-sdks-let-a-developer-plug-in):
    in TypeScript a plain interface is the common storage hook, and the
    adapters that last ship with a conformance suite.

14. **The request that holds the turn runs the queue.** When a message for
    the agent arrives during a turn, its request stores it and returns. The
    request running the turn finds it when that turn ends and runs it next.
    Every request comes from the same developer's backend, so which
    connection carries a turn's events does not change who receives them.
    Rejected: having the second request poll until the turn is free (the
    poll interval trades latency against query cost and has no good value),
    and refusing the second message with a 409 (a room has several writers
    by design).

    What this costs, and is accepted: one turn runs at a time in a session.
    A second person's request to the agent waits while the first turn runs a
    slow tool or waits up to 60 seconds for a function result. People can
    still talk to each other meanwhile. This repository's history records
    the same complaint, long work blocking a room, and fixed it with
    background agents
    ([research](research.md#lessons-the-changelogs-record), lesson 5).
    Non-goals 5 and 14 defer those, so this version does not keep that
    lesson.

15. **The hosted platform uses only the public ports.** Its keys, credits and
    Stripe code are adapters passed to `createRallyServer`. Rejected: a
    hosted build with internal hooks. If the ports are not enough for Juno,
    they are not enough for a self-hoster, and this is the cheapest way to
    find out. Decision 22 is why this matters.

16. **A failed addressing decision means the agent replies.** If the decision
    model errors, Rally proceeds as if the message were for the agent and
    reports the fallback. Rejected: staying silent. An unwanted reply is seen
    at once; a missing reply looks like a slow agent.

17. **A program that calls a function tool is stopped and run again with
    the answers.** A program runs in an isolate inside one request, and a
    function call is answered by a later request, so the isolate cannot wait.
    Rally lets the program's MCP calls in flight finish, records every
    function call the program is waiting on, ends the run, and emits those
    calls together. When the results are posted, the next request runs the
    program again from the top. Each call it meets is answered from its
    receipt by position and input, so no MCP call is made twice and the
    program reaches the same point with the answers in hand. This is the
    replay Code Mode already uses after a crash
    ([`code-mode.md`](../../code-mode.md)), now used on purpose. Rejected:
    - *Forbidding function tools in a program*, the earlier draft of this
      PRD. The founder ruled on 2026-12-17 that a program calls both kinds.
    - *Holding the request open until the results arrive.* Nothing can
      signal one request from another without a Durable Object, so the
      waiting request would poll the store.
    - *Rally calling a URL the developer hosts.* That is what an MCP server
      already is. OpenRouter, OpenAI and Anthropic all hand a function
      call back to the caller and wait for its result
      ([research](research.md#what-developers-now-expect-whichever-shape)).
      The founder confirmed on 2026-12-17 that "parallel calls to the
      developer backend" means calls handed back on the response.

    A program that awaits one function call and then another is stopped
    and run again once for each, and each wait has its own 60 seconds. Calls
    made together cost one round trip.

    What a future change has to respect: a program that calls a function
    tool must give the same calls on every run. `code-mode.md` records that
    the replay path has no test on the real runtime; this design makes that
    path the normal one, so the test comes with it.

18. **Rally writes the compaction itself.** `POST /v1/responses/compact` is
    part of the Open Responses reference, and the founder ruled on
    2026-12-17 that Rally serves it. OpenRouter documents no such endpoint.
    What it has is `context_management` on a Responses request, for OpenAI
    models only, which returns an item only OpenAI can read
    ([research](research.md#the-compact-endpoint)). So Rally makes one call
    to the named model with its own summary instructions and returns a
    `compaction` item it can read back. That works for every model, and it
    lets Rally keep the one thing a generic summary loses: who said what,
    and what was said to the room. Rejected:
    - *Passing the request to the upstream.* There is nothing to pass it to
      for most models.
    - *Leaving the endpoint out.* Rally would be a superset of the format
      with a hole in it.

    The item's `encrypted_content` field keeps its name so clients parse it,
    but Rally does not encrypt it against the developer: it is the summary in
    a versioned encoding. The developer is trusted with the transcript it
    summarizes.

19. **One licence for everything: AGPL-3.0 or commercial.** The founder
    ruled this on 2026-12-17. One licence is one thing to explain and one
    file to keep.
    What it means for a developer: calling the hosted API or a self-hosted
    server over HTTP needs no licence from Juno. Copying a Rally package
    into a closed product does, so a developer who wants Rally's types
    generates them from the OpenAPI document or buys the commercial
    licence. Rejected: MIT for Bind and the wire schemas, which an earlier
    draft of this PRD proposed.

20. **The loop is rebuilt if the old one does not fit.** The founder ruled
    on 2026-12-17 that the ideas and lessons matter more than the code, and
    that Bind need not be kept or published. Rollout step 2 first tries the
    Bind kernel inside one request, because it exists and is tested. If it
    needs more than small changes, a smaller loop is written in the server
    package and `packages/bind` is deleted. Rejected: treating Bind as a
    fixed part the design must fit around.

21. **A function result is waited for 60 seconds, and a late one is
    refused.** The number is the founder's, given on 2026-12-17. Nothing
    runs between requests, so the limit is checked when the next events
    request loads the session: a call older than 60 seconds is answered with
    `tool_result_not_received` and the turn carries on. Rejected:
    - *Accepting a late result if nothing else has happened yet.* A
      90-second tool would then work in a quiet room and fail in a busy
      one. A limit that always fails the same way is found on the first
      try.
    - *No limit.* One lost result would hold every later turn in the
      session.
    - *Giving up at the instant the 60 seconds end.* That needs a timer,
      which is a Durable Object alarm or a scheduled sweep of every session.

    What this costs, and is accepted: a turn queued behind a call that never
    gets a result does not start until someone next posts to the session.

22. **The open source server is the product. The hosted platform is how it
    reaches the market and is paid for.** The founder stated this on
    2026-12-17. What follows from it:
    - Every behavior of the API lives in the server package. The hosted app
      holds accounts, credits, Stripe and the console, and nothing a
      conversation depends on.
    - The store interface with its test suite, the runtimes other than
      Workers, and the ports are the product's own surface. A self-hoster
      is the first user, not a second implementation to be added later.
    - When the two compete for build time, the server, its self-host
      template and its documentation come first. The console is the
      smallest thing that sells credits.

    Rejected: building the hosted service first and pulling a self-hostable
    server out of it later. A server shaped around one deployment grows
    private doors, which decision 15 exists to prevent.

## Data model

Sketch only. The authority is the migration the Postgres adapter ships.

**In the store, keyed by account and session.**

| Table | Holds |
| --- | --- |
| `sessions` | `id`, `account_id`, the agent, budget, usage totals, `last_sequence`, status, the turn that holds the session, its lease token and expiry |
| `participants` | `session_id`, `id` (the developer's), `name`, `instructions`, personal tool definitions without secrets, joined and left sequence |
| `credentials` | One row per MCP entry: `session_id`, `participant_id` or null for shared, `server_label`, ciphertext and nonce when the entry has a token, the server's tool list as last fetched, updated time |
| `events` | `session_id`, `sequence`, `id`, `type`, `turn_id`, payload, created time. `(session_id, sequence)` and the client `id` are unique. |
| `turns` | `id`, status (`queued`, `in_progress`, `requires_action`, `completed`, `failed`, `cancelled`, `interrupted`), acting participant, the message that started it, the agent copy it runs with, usage, whether a cancel was asked for |
| `pending_calls` | `call_id`, `turn_id`, tool name, arguments, acting participant, status, the store's time when it was emitted |
| `tool_receipts` | One row per MCP call, written before the call and settled after, so an interrupted turn can name a call whose outcome is unknown |

**On the hosted platform, in the same Postgres database.** `accounts`,
`api_keys` (a hash, never the key), `credit_ledger` (append-only purchases,
fees, usage and refunds in micro-US-dollars) and a balance per account.

Nothing is backfilled. The existing product's tables and databases are
deleted with it; there are no customers whose data has to be kept.

## Regional impact

The current tree runs a Global registry and regional Workers with bridges
between them, built for Organizations with a data region. That machinery is
removed with the product. A session's transcript and tokens rest wherever
the store is. The hosted platform has one Postgres database in one region,
and its Workers are placed beside it, so a caller on another continent pays
one long round trip per request and none per query. The region is chosen
with the Postgres provider, on cost (open question 1). A second region waits
for a customer who needs one. A self-hoster chooses their own.

## Security and trust model

- **The developer's key is the only authority.** A request with a valid key
  may create sessions, post as any participant it names, and read everything
  in the sessions that account created. Rally does not verify that a named
  participant is a real person. A leaked key is a full compromise of that
  account's sessions; keys are stored hashed and can be revoked.
- **Accounts are isolated.** A session belongs to the account whose key
  created it. Another account's key gets 404. Every store read and write
  carries the account id; the store's test suite checks that none works
  without it.
- **A participant cannot forge an author.** The author reaches the model in a
  server-written trailer. Text a person types that looks like one is escaped
  before the model sees it (`withoutForgedAttribution` today).
- **A participant cannot borrow another's tool by asking.** The check is on
  the acting participant, set by the server from the message's author. It is
  made again before every tool call. The model's wish is not an input to it.
- **A shared room shares results.** A tool result enters the transcript, and
  every later turn reads the transcript, whoever it acts for. A developer who
  gives Maya a personal tool is also showing its output to everyone in the
  room. The API documentation says this plainly.
- **Tokens.** Encrypted at rest with a key from the deployment's secrets,
  never logged, never returned, never placed in the event log or in model
  context, deleted with the participant or session.
- **MCP servers are untrusted.** A server's tool descriptions and results are
  data. Rally fetches a URL the developer supplies; on the hosted platform it
  refuses addresses that are not public.
- **Code Mode** runs in an isolate with no network and one capability: the
  tools of its own turn.
- **Errors name the field and never the value.** A 400 carries the path of
  the rejected field and an issue code, built with the helpers in
  [`naming-a-schema-failure.md`](../../naming-a-schema-failure.md).
- **No secrets in the repository**, as now.

## Agent behavior

**What the agent is given.** The developer's instructions; a roster of
participants by id and name; each human message with its author; a marker on
messages that were said to the room and not to the agent; the acting
participant's own `instructions`, delivered inside that person's message and
applied to that person's requests only; and one tool catalogue for the room.

**Tools.** The agent has no built-in tool except Code Mode, and that only
when the session lists `rally:code`. Every other tool is the developer's:
function tools with the developer's own names and schemas, and the tools an
MCP server lists, passed through with the server's label as their namespace.
Code Mode keeps the contract in [`code-mode.md`](../../code-mode.md): one
tool, `code_execute`, serial, with no network. A program may call any tool
of its turn. An MCP call runs at once. A function call cannot be answered
inside the request, so the program is stopped, the calls it is waiting on are
emitted together, and when their results arrive the program is run again from
the top with every finished call answered from its receipt (key design
decision 17). The pre-run check that already refuses a program a re-run
cannot match applies to every program that calls a function tool. Code Mode
exists only on Cloudflare Workers, where the Worker Loader runs the program.

**What the agent may not do.** Choose whose account a call uses. Call a
personal tool for anyone but its owner. Ask a person to approve a call.

**Refusals.** A refused call returns a tool result the model reads, with a
stable code and a sentence that includes the next action.

| Code | When | Sentence the model reads |
| --- | --- | --- |
| `tool_belongs_to_another_participant` | The acting participant does not own the personal tool. | "`{tool}` is a personal tool of {owners}, and this turn acts for {speaker}. Do not call it again in this turn. Tell {speaker} that {owners} can ask for this." |
| `tool_needs_a_participant` | A personal tool was called in a turn with no acting participant. | "`{tool}` is a personal tool and no person started this turn. Do not call it again. Say that one of its owners, {owners}, has to ask." |
| `credential_rejected` | The MCP server refused the acting participant's own token. | "The `{server}` server rejected {speaker}'s credential. Do not call it again in this turn. Tell {speaker} to reconnect `{server}`." |
| `credential_rejected` | The MCP server refused the shared token. | "The `{server}` server rejected this service's shared credential. Do not call it again in this turn. Say that `{server}` is unavailable and that whoever runs this service has to fix it; no one in the room can." |
| `tool_result_not_received` | No result was posted within 60 seconds of the call. | "No result arrived for `{tool}`. It may or may not have run. Do not call it again. Tell the room the outcome is unknown." |
| `mcp_server_unreachable` | The connection failed before the call was sent: the name did not resolve, or the connection or its TLS was refused. | "The `{server}` server could not be reached, so nothing ran. You may try once more; if it fails again, tell {speaker}." |
| `mcp_call_outcome_unknown` | The call was sent and no answer came back: the connection dropped or the server stopped responding. | "The `{server}` server did not answer after `{tool}` was sent. It may or may not have run. Do not call it again. Tell {speaker} the outcome is unknown." |
| `turn_cancelled` | The turn that made a function call was cancelled, or its author left, before the result arrived. | "The turn that made this call was cancelled before its result arrived. It may or may not have run. Do not call it again unless someone asks again." |

In a turn no person started there is no {speaker}. A sentence that would
tell {speaker} something says "say so in your reply" in its place.

**What a developer sees while it works.** Item events as each item starts and
finishes, text deltas, each tool call with `on_behalf_of`, and the turn's
usage at the end.

**Model-usability acceptance.** The refusal sentences and the room
instructions are evaluated on the configured medium fallback model for: a
personal tool asked for by its owner, the same tool asked for by someone
else, two people with the same MCP server, a people-only exchange followed by
a request that refers back to it, and no repeated call after a refusal.

The full catalogue required by [`prds.md`](../../prds.md) for a tool is
[`code-mode.md`](../../code-mode.md) for `code_execute`. This PRD adds no
other tool of Rally's own.

## Provider configuration

- **OpenRouter:** one key for the hosted platform with access to the
  Responses and Decisions routes. The TypeSafe key is retired once the
  classifier has moved.
- **Stripe:** a product for credit purchases through Checkout, and the
  webhook that credits the ledger. The subscription products of the old
  plans are archived.
- **Cloudflare:** a new Worker for the API with placement beside the
  database, a Hyperdrive configuration for Postgres, and the Worker Loader
  binding for Code Mode. The old product's Workers, Durable Object
  namespaces, queues, databases and buckets are deleted in rollout step 1.
- **Postgres:** one database for the hosted platform. The provider and the
  region are chosen by the analysis at the start of rollout step 4 (open
  question 1).
- **Google, Slack, GitHub, Linear, Notion, Resend, Apple, Expo:** the
  provider apps of the old product are retired with it.

## Rollout

No flag. Each surface ships to everyone when it merges.

1. **Clear the repository.** Tag the last commit of the Canvases and
   Sidekicks product, then delete it from `main` in one change, keeping the
   pieces listed in [`design.md`](design.md#the-repository-afterwards).
   Rewrite the implementation brief and the agent rule sheet in the same
   change. Delete the old product's deployed Workers, Durable Object
   namespaces, queues, databases and buckets in the same step. There are no
   customers, so there is no notice, export or refund to schedule.
2. **Prove the loop in a request.** Run the Bind kernel with in-memory ports
   inside one `fetch` call, with no Durable Object. This is believed to work
   from reading `RunHarnessInput` and has not been run. If it needs more
   than small changes, write a smaller loop in the server package and delete
   `packages/bind` (key design decision 20). Everything after this step
   rests on a loop that runs in a request, so it comes before any other
   build work.
3. **The server package and the stateless endpoint.** `createRallyServer`,
   `POST /v1/responses` with participants, authors, addressing and personal
   function tools, with a static key, and the self-host template. The first
   thing that ships is something anyone can deploy.
4. **The store and sessions.** First choose the hosted Postgres provider
   and region by analysis (open question 1). Then the store interface, its
   test suite, the Postgres adapter, the session object, events, the turn
   lease and queue, MCP with supplied tokens, function calls, budget, and
   Code Mode on Workers.
5. **The hosted platform.** Accounts, keys, the credit ledger, Stripe, the
   console.

Turning it off: a surface that misbehaves is removed by reverting its change.
Hosted spend stops for one account by revoking its keys.

## Acceptance

1. The OpenAI SDK, pointed at the base URL with a Rally key, completes a
   plain Responses request with a function tool round trip and a streamed
   reply, and `usage.cost` is present.
2. With two participants, "Theo, did you see the numbers?" from Maya returns
   one `rally:no_reply` item and makes no conversation-model call. The same
   request with `mode: "always"` returns a reply.
3. A follow-up request that includes the earlier `rally:no_reply` item and a
   question about what Maya said gets an answer that uses her message.
4. Maya's personal function tool: in her turn the call is returned with
   `on_behalf_of: "p_maya"`. In Theo's turn the output and the stream hold no
   `function_call` for it, only a `rally:refused_call`, and the reply tells
   Theo that Maya can ask.
5. A session with Maya and Theo each bringing the same MCP server with their
   own token, against a test server that echoes the bearer: each call carries
   the acting participant's token, and a participant with no token is
   refused.
6. While a function call is waiting in a session, a people-only message from
   another participant is accepted and appears in the event list before the
   tool result.
7. Two messages for the agent sent at the same moment produce two turns in
   sequence order. The second request returns `session.turn.queued`, and the
   second turn's events arrive on the first request.
8. A request closed mid-turn leaves the turn `interrupted`. The next request
   reports it, and `GET .../events?after=` yields every stored event once.
9. A session turn makes one store read and one store write before the
   conversation model is called, with `reply: "always"` and with addressing
   decided. Both are counted in a test against the store.
10. On the hosted platform, a $100.00 purchase raises the balance by $92.00,
    a request lowers it by `usage.cost`, and a zero balance returns 402.
11. The self-host template, deployed to a fresh Cloudflare account with
    Hyperdrive in front of a Postgres database, one API key and one
    OpenRouter key, passes flows 1 to 8.
12. The same server on Node with Postgres passes flows 1 to 8.
13. The store's test suite passes against the Postgres adapter.
14. The Open Responses acceptance tests are run against the stateless
    endpoint and the result is recorded.
15. On Workers, a Code Mode program that calls an MCP tool and then two
    function tools in `Promise.all` emits both function calls together.
    After both results are posted the program returns a value built from
    all three, and the test MCP server has received exactly one call.
16. A transcript where Maya asks for a report, Theo and Maya then talk to
    each other, and Theo's last message to the agent is unanswered, is sent
    to `POST /v1/responses/compact`. The output is one `compaction` item and
    Theo's last message with `author: "p_theo"`. A `POST /v1/responses` with
    that output acts for Theo, and a later question "what did Maya ask for?"
    is answered with the report. The same flow passes on a model that is not
    OpenAI's.
17. In a session, a function result posted 61 seconds after its call, on a
    store whose clock the test controls, is refused with
    `session.tool_result.rejected`, the transcript holds
    `tool_result_not_received` for that call, and the turn completes. The
    same result posted at 59 seconds is accepted.

## Open questions

Undecided, and what each answer changes.

1. **Which Postgres, and where.** Answered by analysis on 2026-12-17, as the
   founder asked: Neon, a fixed always-on compute in `aws-us-east-1`,
   reached through Hyperdrive with the direct connection string, and the
   Worker placed beside it. The analysis, now in git history, had the prices
   and the reasons. Superseded: the founder chose PlanetScale Postgres behind
   Hyperdrive.

Numbers that are the team's to set, per
[`adding-security-defensive-and-other-limits.md`](../../adding-security-defensive-and-other-limits.md).

2. **The turn lease.** Answered on 2026-12-17: the founder accepted the
   recommendation of a lease of 30 seconds, renewed every 5 seconds by the
   request that runs the turn. A dropped request then holds up the session's
   queue for at most 30 seconds, a cancel takes effect within 5, the lease
   survives four missed renewals in a row, and each running turn costs one
   small write every 5 seconds. The founder also accepted Code Mode's quiet
   window of 25 milliseconds.

Settled on 2026-12-17 and recorded above: the fee (8%), the wait for a
function result (60 seconds), how long an idle session is kept (until
deleted), size caps (none in this version), the turn lease and Code Mode's
quiet window.

Still the team's to set, for the hosted platform: a minimum password length,
how long a console sign-in lasts, and a sign-up rate limit. Until then there
is none of each.
