# Rally implementation brief

> Created 2026-08-05. Rewritten 2026-12-17 for the
> [multi-person agent API](../2026-12-17_multi-person-agent-api/prd.md),
> which replaced the Canvases and Sidekicks app with an API; that PRD's
> "Impact on the product contract" section and decision log are the
> reasoning. The earlier contract is in git history.
>
> The product contract for Rally as a whole. Unlike a per-change PRD, this
> one stays current: every other document defers to it on what Rally *is*,
> and it is edited when the contract changes.
>
> Conventions for this folder: [`../../prds.md`](../../prds.md).

Rally is an open source inference and agent API for conversations with two
or more people and one agent. A developer builds the product people see;
Rally gives that product an agent that knows who is speaking, answers only
when it is spoken to, and uses each person's own tools with that person's
own authority. The open source server is the product. Juno AI Labs runs a
hosted copy, which is how the work reaches developers and is paid for.

## Product contract

- Rally is called only from a developer's backend, with the developer's API
  key. The key is trusted fully: the developer says who each participant is
  and who wrote each message. A browser never talks to Rally.
- There are two shapes. The stateless shape is OpenAI's Responses API with
  participants, authors and addressing added; the developer keeps the
  transcript and runs every tool. The stateful shape keeps sessions in a
  database, runs MCP tools inside Rally, and hands function tools back to the
  developer. Each shape is modelled on the most used API of its kind, changed
  only where several people require it.
- A participant exists only because the developer named them. Reading a
  session creates no participation.
- Each message has an author. The agent answers a message meant for it and
  stays silent on speech between people, returning `rally:no_reply`. The
  developer can force or forbid a reply for any message.
- The agent uses the tools the developer supplied: shared tools, and each
  participant's own. Every call is authorized against the acting participant,
  the author of the message that started the turn. A call to another
  person's tool is refused by name, with the owner named.
- No tool call waits for human approval. Every call is idempotent where the
  tool allows and recorded as an event in the session's log; each model
  call's usage is reported with the key that made it.
- The developer supplies MCP tokens. Rally does not run OAuth. Tokens are
  encrypted at rest and never returned.
- OpenRouter is the only upstream, for the conversation model and the
  decision model. Any model OpenRouter offers may be named.
- Every response and turn reports its cost. On the hosted platform an
  account holds prepaid credits; Juno's fee is 8% of each purchase and usage
  is debited at provider cost.
- Sessions are kept until the developer deletes them.

## What this version does not do

Artifacts, schedules, sandboxes, a conversation interface, bring-your-own
model keys on the hosted platform, and tool approval. Each is a non-goal or
deferred item in the [PRD](../2026-12-17_multi-person-agent-api/prd.md#non-goals).
