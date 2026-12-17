# Multi-person agent API

> Created 2026-12-17.
>
> Rally stops being an app and becomes an API: inference and agent sessions
> for conversations with two or more people and one agent, hosted by Juno and
> self-hostable on Cloudflare. Wire shapes, self-host ports and the repository
> map are in [`design.md`](design.md). Provider research, the audit of this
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
holds the transcript and runs the tools. A **stateful** one, sessions, follows
the session-and-events shape of OpenAI's Agents API and Anthropic's Managed
Agents: Rally holds the transcript, runs the loop, calls MCP servers with
tokens the developer supplies, and hands function calls back. Juno hosts it
and charges a fee when a developer buys credits. Anyone can run the same
server on their own Cloudflare account. The Canvases and Sidekicks product,
its desktop, browser and mobile apps, and its connectors are deleted.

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
a message and never to a session, a message the agent ignored must still be
visible to it later, and long work must not block the room.

**What is not known.** No customer request, interview or measurement for this
API is recorded in this repository. The decision to make Rally an API is the
founder's, given on 2026-12-17. This PRD records that decision and the
reasoning above; it does not claim demand evidence it does not have. The
first evidence will be whether developers send requests.

## Goals

1. A developer who points the OpenAI SDK at Rally's base URL and sends a
   Responses request with no Rally field gets a correct reply, with function
   tools, streaming and exact cost.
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
   the session's MCP tools, with the same authority as a direct call.
7. A developer chooses the conversation model and the decision model that
   judges addressing. Both run through OpenRouter.
8. Every response and every turn reports its cost in US dollars and the
   participant it is attributed to.
9. On the hosted platform a developer signs up, creates an API key, buys
   credits and sees their balance and usage. Juno's revenue is a fee on the
   credit purchase. Inference is debited at provider cost.
10. A self-hoster deploys the same server to their own Cloudflare account
    from a short entry file, with their own key check, upstream key, secret
    store and usage sink, and takes upgrades with a package update.
11. The repository contains the API, its hosted platform and nothing of the
    old product. Bind is MIT licensed.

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
   function tools only. Deferred: a stateless request has nowhere to keep a
   credential or a program's receipts.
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
14. **Self-hosting off Cloudflare.** No Node, Docker or Postgres build.
    Deferred.
15. **Swapping out the transcript's storage.** A self-hoster mirrors
    committed events to their own store; they do not replace Durable Object
    SQLite as the authority. Rejected for this version, in key design
    decision 12.
16. **Presence, read state, mentions, notifications, message editing.**
    Rejected. These belong to the developer's product.
17. **More than one agent in a conversation.** Deferred.
18. **Forking a session, or merging two.** Deferred. The retired Breakouts
    design is the starting point
    ([research](research.md#deleted-or-reduced-ranked-by-value-to-the-api)).
19. **Moving existing Rally customers' Canvases and Sidekicks to the API.**
    Rejected. What happens to those customers is an open question below.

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
names the field and points to sessions.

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
one request per message.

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
room. When the acting participant owns the tool, the `function_call` item is
returned with `on_behalf_of` set, and the developer runs it as that person.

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
| Follow events | `GET /v1/sessions/{id}/events/stream?after=<sequence>` |

**Creating.** The developer sends the agent inline. `items` may seed the
session with an existing transcript, for example one built up in the
stateless shape; seeded items are marked as imported and Rally does not claim
to have run them. The session copies the agent. A later change to the agent
applies to turns that start after it; a running turn keeps the copy it began
with.

**Sending a message.** The developer posts a `session.input.message` event
with the participant's id as `author`. Rally appends it to the transcript,
gives it the next sequence number, and decides addressing as in the stateless
shape. Each message may carry its own `reply` of `auto`, `always` or `never`.

- If the message is for people, Rally appends a `rally:no_reply` item and
  starts nothing. This never waits for a running turn.
- If it is for the agent and no turn is running, a turn starts with the
  author as the acting participant.
- If a turn is running, the message waits and becomes its own turn, acting
  for its own author. The one exception is `delivery: "steer"`: a message
  from the acting participant of the running turn joins that turn. A steer
  from anyone else is queued, and the event Rally emits says so.

**Tools in a session.** Three kinds, on the agent or on a participant:

- `function`: Rally emits the call with `on_behalf_of`, the session's status
  becomes `requires_action`, and the developer posts a
  `session.input.tool_result`. People can keep sending messages meanwhile.
  People-to-people messages are appended at once; messages for the agent
  queue behind the waiting turn.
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
  the session's MCP tools. Each call inside the program is authorized as a
  direct call would be.

**Tokens.** The developer does the OAuth and gives Rally the result. Rally
encrypts tokens at rest, never returns them, never writes them to the event
log, and deletes them when the participant is removed or the session is
deleted. Rally does not refresh a token. When an MCP server rejects one, the
call is refused by name, Rally emits `session.credential.rejected` with the
participant and server, and the developer `PUT`s a fresh token.

**Turns with no person.** A message with no `author` (a system or scheduled
prompt from the developer's backend) starts a turn with no acting
participant. Shared tools work. Personal tools refuse by name.

**Following a session.** `POST .../events` with `Accept: text/event-stream`
streams the events that result, ending when the turn the request started
finishes, waits on the developer, or is answered with `rally:no_reply`.
`GET .../events/stream` stays open for a backend that relays to many clients.
Every stored event has a sequence number, and both the list and the stream
take `after`, so a client that reconnects misses nothing. Text deltas are
live only; a client that joins mid-item first receives the text so far.

**Stopping.** `session.input.cancel` stops the running turn, or a named one.
Queued turns stay queued.

**Budget.** A session may carry a `budget` in US dollars, set by the
developer. When spend reaches it, the running turn stops, the session's
status becomes `budget_reached`, and new turns are refused until the
developer raises it. Messages between people are still accepted.

**States.** A session is `idle`, `in_progress`, `requires_action`,
`budget_reached` or `failed`. It accepts messages in every state except after
deletion. A deleted or unknown session returns 404. Posting an event twice
with the same client `id` appends it once.

### Money

Every response and every completed turn carries `usage` with token counts
and `cost` in US dollars, split into the conversation model's cost and the
decision model's cost. A turn's usage names its acting participant, and a
session reports totals per participant, so a developer can bill their own
users.

On the hosted platform an account holds prepaid credits. A purchase adds the
amount paid less Juno's fee. Each model call debits its provider cost. At a
zero balance requests return 402 with `insufficient_credits`, and a running
turn stops as it does at a budget. There is no bring-your-own-key and no
per-token markup. The fee percentage is the team's number to set.

### The hosted console

A small web console lets a developer sign up, create and revoke API keys,
buy credits through Stripe Checkout, and read their balance and recent usage.
It has no conversation interface. States: no key yet (the page shows how to
make one), no credit (the page says requests will return 402), and Stripe
unavailable (purchase is disabled with the reason; keys and usage still
work).

### Self-hosting

A self-hoster installs one package and writes one entry file:

```ts
import { createRallyServer, staticKeys } from "@rally/server";

const rally = createRallyServer({
  authenticate: staticKeys((env) => env.RALLY_API_KEYS),
  upstream: (env) => ({
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: env.OPENROUTER_API_KEY,
  }),
});

export const Session = rally.Session; // the Durable Object class
export default rally.worker;
```

There is no class to extend and no method to override. Everything a
self-hoster can change is a plain function or object passed to
`createRallyServer`: who may call (`authenticate`), where models are
(`upstream`), where tokens are kept (`secrets`), where usage goes (`usage`),
a copy of every committed event (`onCommitted`), and a policy check before a
tool call (`beforeToolCall`). Each has a default except `authenticate` and
`upstream`. The stateless endpoint needs no Durable Object. A session needs
one Durable Object class and no database. Code Mode needs the Worker Loader
binding and is absent without it.

The hosted platform is built from the same package with its own adapters for
keys and credits. It uses no private door into the server.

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

None yet.

## Key design decisions

1. **Two shapes, each templated on what developers already use.** The
   stateless shape is Open Responses, which OpenRouter (the provider weighted
   most), OpenAI and xAI all serve. The stateful shape is sessions and
   events. Rejected: one wire for both, a Responses request with an optional
   conversation id. A room with several writers is not a request and a
   response: most messages between people want no response, two people send
   at once, and the agent's turn outlives any one request.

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
   they need. This keeps rule 14 of
   [`agent-tools.md`](../../agent-tools.md).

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
    route is removed. Rejected: keeping several upstreams behind Rally's own
    model names. With no bring-your-own-key, a developer's model choice has
    to mean one thing.

12. **A self-hoster passes functions to a factory; they do not extend a
    class, and they mirror storage instead of replacing it.**
    `createRallyServer(config)` returns a finished Durable Object class and a
    Worker. Rejected:
    - *Extending a base class*, as Cloudflare's `Agent` and PartyServer do.
      A subclass couples to protected internals, so every internal becomes
      public API. Cloudflare's own SDK is moving from inheritance to
      composition, and Mastra's storage class hierarchy forced custom stores
      to be rewritten at its 1.0.
    - *A `ConversationStore` adapter on the write path*, as the OpenAI and
      Claude SDKs have. The loop's lease, ordering and crash recovery depend
      on synchronous storage in the same object. A remote store adds a
      network call and a failure mode to every event. Instead `onCommitted`
      hands each committed event to the self-hoster in order, to copy
      anywhere.
    - *A second Worker bound as a service* for hooks. Two deploys and an
      ordering rule, for code the self-hoster already trusts.
    - *A template to fork.* Every fix becomes a merge.

    The evidence is in
    [research](research.md#how-a-self-hoster-extends-a-durable-object-server).

13. **The hosted platform uses only the public ports.** Its keys, credits and
    Stripe code are adapters passed to `createRallyServer`. Rejected: a
    hosted build with internal hooks. If the ports are not enough for Juno,
    they are not enough for a self-hoster, and this is the cheapest way to
    find out.

14. **A failed addressing decision means the agent replies.** If the decision
    model errors, Rally proceeds as if the message were for the agent and
    reports the fallback. Rejected: staying silent. An unwanted reply is seen
    at once; a missing reply looks like a slow agent.

## Data model

Sketch only. The authority is the migration that ships.

**Per session, in the session's Durable Object SQLite.** The existing ordered
transcript, lease, tool receipt and stream checkpoint tables stay. Added or
reshaped:

| Table | Holds |
| --- | --- |
| `participants` | `id` (the developer's), `name`, `instructions`, personal tool definitions without secrets, joined and left sequence |
| `credentials` | `participant_id` or null for shared, `server_label`, ciphertext, nonce, updated time |
| `events` | `sequence`, `id`, `type`, `turn_id`, payload, created time; the client `id` is unique |
| `turns` | `id`, status, acting participant, the message that started it, the frozen agent copy, usage |
| `pending_calls` | `call_id`, `turn_id`, tool name, arguments, acting participant, status |

**Per hosted deployment, in D1.** `accounts`, `api_keys` (a hash, never the
key), `credit_ledger` (append-only purchases, fees, usage and refunds in
micro-US-dollars) and a balance per account. A self-hosted deployment has no
D1.

Nothing is backfilled. The existing product's tables are dropped with it.

## Regional impact

The current tree runs a Global registry and regional Workers with bridges
between them, built for Organizations with a data region. That machinery is
removed with the product. A session is one Durable Object, placed by
Cloudflare near its first request, and its transcript and tokens rest there.
The hosted platform's D1 holds accounts, keys and the credit ledger, and no
conversation content. Pinning a session to a jurisdiction is not in this
version; whether an early customer needs it is an open question.

## Security and trust model

- **The developer's key is the only authority.** A request with a valid key
  may create sessions, post as any participant it names, and read everything
  in the sessions that account created. Rally does not verify that a named
  participant is a real person. A leaked key is a full compromise of that
  account's sessions; keys are stored hashed and can be revoked.
- **Accounts are isolated.** A session belongs to the account whose key
  created it. Another account's key gets 404.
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
tool, `code_execute`, serial, with no network. In a session a program may
call the turn's MCP tools and may not call a function tool, because a
function call leaves the server and a program cannot wait for it.

**What the agent may not do.** Choose whose account a call uses. Call a
personal tool for anyone but its owner. Ask a person to approve a call.

**Refusals.** A refused call returns a tool result the model reads, with a
stable code and a sentence that includes the next action.

| Code | When | Sentence the model reads |
| --- | --- | --- |
| `tool_belongs_to_another_participant` | The acting participant does not own the personal tool. | "`{tool}` is a personal tool of {owners}, and this turn acts for {speaker}. Do not call it again in this turn. Tell {speaker} that {owners} can ask for this." |
| `tool_needs_a_participant` | A personal tool was called in a turn with no acting participant. | "`{tool}` is a personal tool and no person started this turn. Do not call it again. Say that one of its owners, {owners}, has to ask." |
| `credential_rejected` | The MCP server refused the token. | "The `{server}` server rejected {speaker}'s credential. Do not call it again in this turn. Tell {speaker} to reconnect `{server}`." |
| `tool_result_not_received` | The wait for a function result ended. | "No result arrived for `{tool}`. It may or may not have run. Do not call it again. Tell the room the outcome is unknown." |
| `mcp_server_unreachable` | The server did not answer. | "The `{server}` server could not be reached, so nothing ran. You may try once more; if it fails again, tell {speaker}." |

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
- **Cloudflare:** a new Worker and Durable Object namespace for the API, the
  Worker Loader binding for Code Mode, and a D1 database for the hosted
  platform. The old product's Workers, queues, databases and buckets are
  deleted on the date the team sets.
- **Google, Slack, GitHub, Linear, Notion, Resend, Apple, Expo:** the
  provider apps of the old product are retired with it.

## Rollout

No flag. Each surface ships to everyone when it merges.

1. **Clear the repository.** Tag the last commit of the Canvases and
   Sidekicks product, then delete it from `main` in one change, keeping the
   pieces listed in [`design.md`](design.md#the-repository-afterwards).
   Rewrite the implementation brief and the agent rule sheet in the same
   change.
2. **The server package and the stateless endpoint.** `createRallyServer`,
   `POST /v1/responses` with participants, authors, addressing and personal
   function tools, on a self-hosted deployment with a static key.
3. **Sessions.** The session object, events, MCP with supplied tokens,
   function calls, Code Mode, budget.
4. **The hosted platform.** Accounts, keys, the credit ledger, Stripe, the
   console.
`packages/bind` becomes MIT in step 1.

Turning it off: a surface that misbehaves is removed by reverting its change.
Hosted spend stops for one account by revoking its keys.

Shutting down the running product (notice to customers, export of their
data, refunds, and the date the old Workers and data are deleted) is the
team's decision and is not scheduled here.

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
   `on_behalf_of: "p_maya"`. In Theo's turn it is not returned, and the reply
   tells Theo that Maya can ask.
5. A session with Maya and Theo each bringing the same MCP server with their
   own token, against a test server that echoes the bearer: each call carries
   the acting participant's token, and a participant with no token is
   refused.
6. While a function call is waiting in a session, a people-only message from
   another participant is accepted and appears in the event list before the
   tool result.
7. A stream closed mid-turn and reopened with `after` yields every stored
   event once.
8. On the hosted platform, a purchase raises the balance by the amount less
   the fee, a request lowers it by `usage.cost`, and a zero balance returns
   402.
9. The self-host template, deployed to a fresh Cloudflare account with one
   API key and one OpenRouter key, passes flows 1 to 7.
10. The Open Responses acceptance tests are run against the stateless
    endpoint and the result is recorded.

## Open questions

Readings of the founder's direction that this PRD assumed. Each changes the
design if wrong.

1. **The stateful template.** This PRD picks the session-and-events shape
   with OpenAI's item vocabulary (decision 2). If "most popular" meant
   stateful Responses with a conversation id, the stateful half is redrawn.
2. **"Always go through the developer"** is read as: no participant ever
   holds a Rally credential (non-goal 3).
3. **Code Mode** is read as: in sessions only, calling MCP tools only.
4. **The decision model** is read as: reached through OpenRouter's Decisions
   API, and the Azure route goes (decision 11).
5. **"Hook your own storage"** is read as satisfied by a mirror of committed
   events (decision 12). A self-hoster who must keep the transcript out of
   Durable Object storage is not served.

Undecided, and what each answer changes.

6. **Existing customers.** Notice, export, refunds and the shutdown date.
   Blocks deleting the deployed product and its data; does not block
   repository work.
7. **Licence of what a developer imports.** Bind is to be MIT. The wire
   schemas and any client types are imported into closed products, which the
   AGPL does not suit. Recommended: MIT for those too, AGPL or commercial for
   the server.
8. **Does the hosted platform limit which OpenRouter models a developer may
   name?** An open list means any tool-capable model; a list is a support
   promise.
9. **Is Code Mode metered?** Each program loads a Dynamic Worker that
   Cloudflare bills. Either the cost is debited from credits or Juno carries
   it.
10. **`POST /v1/responses/compact`.** It is in the Open Responses core. A
    compacted transcript has to keep who said what. Until this is designed
    Rally is a client-compatible superset, not a certified one.
11. **Jurisdiction.** Whether any early customer needs sessions pinned to a
    region.
12. **Stateless on Bind.** The stateless endpoint needs the loop kernel to
    run with in-memory ports instead of a persistent object. Believed
    workable from reading `RunHarnessInput`; not yet proven by running it.

Numbers that are the team's to set, per
[`adding-security-defensive-and-other-limits.md`](../../adding-security-defensive-and-other-limits.md).
Each guard is written open until its number is given.

13. The fee on a credit purchase.
14. How long a turn waits for a function result before
    `tool_result_not_received`, if it stops waiting at all.
15. How long a session with no activity is kept, if it is ever removed.
16. The largest roster, request body and tool list accepted.
