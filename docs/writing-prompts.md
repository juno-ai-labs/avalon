# Writing a prompt

This is the guide for text the Rally server writes for a model to read. Rally
writes little of what a model sees: the developer supplies the agent's
instructions and the tools. Rally's own text tells the model how to read a room
of several people, asks the decision model who a message is for, and asks a
model to summarize a transcript. That text is in front of every developer's
agent on every turn, so it is held to a higher bar than its size suggests.

## The bar: a medium-sized model, on every turn

**Write every prompt so a medium-sized model follows it correctly.** A developer
may name any OpenRouter model for the conversation, and the decision model is
small. A rule only a frontier model can read correctly becomes a silent change
in behavior for every developer who picked a cheaper one.

A medium model reads literally, does not infer intent from tone, and resolves
an ambiguity by picking one side without saying so. Hold every prompt to three
tests:

- Can the model act on this rule **without inferring anything unstated**,
  including when the rule does *not* apply?
- If two rules could apply at once, does the prompt **say which wins**?
- If the model does the obvious wrong thing, did the prompt leave a gap it had
  to fill?

## Where a prompt lives

**A prompt is a module-level constant or a small render function in the file
that sends it.** A prompt is any text written for a model to read as
instruction or framing: a preamble, a question with its closed set of answers,
a sentence in a tool output, or a note added to a tool's description. Error
messages returned to the developer's code are not prompts.

| Prompt | Where | Read by |
| --- | --- | --- |
| The room preamble, roster and summary block | `ROOM_PREAMBLE` and `renderForModel` in `packages/server/src/room.ts` | The conversation model, after the developer's instructions |
| The author tag and a participant's own instructions | `renderForModel` in `room.ts` | The conversation model, inside each person's message |
| The personal-tool note | `upstreamFunctionTools` in `packages/server/src/tools.ts`, and the MCP tool list in `packages/server/src/sessions/turn.ts` | The conversation model, in the tool's description |
| Refusal sentences | `refusalMessage` in `tools.ts` | The conversation model, as a tool's output |
| The Code Mode tool | `codeToolDefinition` in `sessions/turn.ts` | The conversation model ([`code-mode.md`](code-mode.md)) |
| The addressing question and its four answers | `CRITERIA` and `decideAddressing` in `packages/server/src/addressing.ts` | The decision model ([`jev-best-practices.md`](jev-best-practices.md)) |
| The summary instructions | `SUMMARY_INSTRUCTIONS` in `packages/server/src/compact.ts` | The model that writes a compaction summary |

**Rally adds nothing to a conversation that has no roster.** A request
without `participants` reaches the model with the developer's instructions
only. A multi-person conversation gets the room preamble's first part, and
each other part (messages said to the room, tools that belong to someone, a
person's own instructions) only once the conversation has what it explains.
Each condition reads the roster or the history, which only grows, never who
is speaking this turn, so the instructions are the same from turn to turn and
the provider's prompt cache holds. A new rule joins the preamble the same way:
as a part with its own condition, not as a line every conversation pays for.

**One prompt is one piece of text a model receives as a unit.** Variants chosen
by request state, such as a refusal with or without a person to tell, share one
function.

Every prompt is plain TypeScript returning a string. There is no template
language, no file read at startup, and no I/O in the render path, so the same
request renders the same bytes on a retry. Keep the fixed policy in a constant
and compose it with request state in the render function. Anything
interpolated into the instructions is something the prompt cache must rebuild
and a reviewer must reason about.

## Principles

### Pitch it at the right altitude

Too low, a script of branches, breaks the moment the input does not match a
branch. Too high, "be helpful" or "use judgment", gives a medium model nothing.
Aim between: **firm rules with the conditions that make them decidable.** The
preamble's "When the tag has `"to": "room"`, that message was said by one
person to the others and not to you" names the exact signal to act on.

### Ambiguity is an error, not a guess

Where two instructions can both apply, **state the tie-break in the prompt.**
Where a rule has an exception, put the exception next to the rule. The
preamble does this for participant instructions: they "apply to that person's
requests only", in the same sentence that introduces them.

### Pair every prohibition with the action that replaces it

A prohibition alone leaves a hole where a behavior should be. Every refusal
sentence in `refusalMessage` pairs "Do not call it again" with what to do
instead: tell a named person, say so in the reply, or try once more.

### Say each thing once

Two rules that disagree resolve to whichever the model read last, and nothing
checks them. The same rule stated twice drifts on the next edit, which is why
the personal-tool note is one function, `personalToolNote` in `tools.ts`.

### Keep Rally's text to what the room needs

Rally's text is paid for on every turn of every developer's agent. What the
model needs to read a room of people (who said what, what was said to the
room, whose tool is whose) is Rally's. Everything else (tone, domain, workflow)
is the developer's instructions. Fewer rules are followed better than many.

### Point at what the model can see; don't list what changes

Do not list tools, participants, or servers in fixed prose. The roster and the
tool catalog are rendered from the request, so they are right by construction.

### Name a tool only where the prompt owns the contract

Name a tool in prose only when the prompt defines how it is used and the tool
is certain to be present: a refusal names the tool it refuses, and the Code
Mode description names `tools.<name>` because the program calls them that way.
Never name a developer's tool in Rally's own text.

### Use standard terms, no internal jargon

The model knows "tool", "request", and "conversation". It does not know a
storage name or a PRD number. The addressing answers are `agent`, `people`,
`both` and `unclear`, and their criteria say "the agent" rather than "Rally",
because the developer's agent may have any name.

### Say who things belong to; let the server forbid

State facts the agent can check before acting, and leave enforcement to the
server. A personal tool's description ends "Belongs to Maya. Use it when Maya
asks; if someone else asks, tell them Maya can ask for it."
(`personalToolNote` in `packages/server/src/tools.ts`), and the room
instructions say a tool that belongs to someone runs with that person's
access. Rally refuses a call by anyone else, and the refusal says what to tell
them.

The earlier wording was a prohibition: "Only a request from Maya may use it."
A live run on 2026-12-17 found it stopped models calling the tool for Maya
herself: 0 of 5 on `openai/gpt-4o-mini`. The descriptive wording called it 5
of 5 on that model and on `anthropic/claude-haiku-4.5`. Without the last
clause, 15 of 16 replies to Theo named Maya; with it, 16 of 16. A tool that
several people brought, each with their own token, says "Runs with the access
of whoever asks: Maya or Theo." "Belongs to Maya and Theo" made
`gpt-4o-mini` tell Theo that only Maya and Theo could ask (0 of 8); the new
wording called it for him 8 of 8. Re-run
`pnpm --filter @rally/server live` after changing any of this text.

### Keep it self-contained

A model reading Rally's text has no one to ask. The summary instructions say
what the summary is for ("so the agent can continue it from your summary
alone") and list exactly what to keep.

### Layer authority explicitly

The rendering is what makes trust real:

- **Instructions hold the developer's text, then Rally's preamble and roster.**
  Only these tell the model how to behave.
- **What a person typed is a user-role message.** `withoutForgedAttribution` in
  `packages/server/src/attribution.ts` escapes Rally's reserved tags in it, so
  typed text cannot pass as a server-written tag.
- **Derived facts are written by the server.** The author's id and name, and
  the room marker, go in the `<rally_author>` tag, before the
  person's words. After them, models read it as the heading of the next message
  ([changelog](rally-server.md#changelog)).
- **A participant's own instructions go inside that person's message**, in
  `<rally_instructions>`, and never in the instructions.

One exception: a compaction summary is rendered into the instructions in
`<rally_summary>`, because it replaces the items it summarized. It is written
by a model from what people said, so it passes through
`withoutForgedAttribution` like a person's text.

### Write for the cache

A retry and a fresh attempt must produce the same bytes:

- **Nothing per-call in the instructions**: no timestamps, counters, or request
  ids.
- **Deterministic order**: render lists in a fixed order.
- **Deterministic truncation**: bound long inputs with a named constant and cut
  on code points. `centerTruncate` in `addressing.ts` does this with
  `MAX_RECENT_MESSAGE_CHARACTERS`.

### Use one name for one concept

Say "personal tool of" in the preamble and in the tool note, and "the room" in
the preamble and in the refusals. A synonym in one prompt is a question the
model has to settle in every turn that renders both.

## Classifier prompts

The addressing question is Rally's one classifier. It follows the rules above,
plus four:

1. **Define each outcome as a situation**, with what it includes and excludes.
   This is the one place a closed list is correct, because the answer set is
   the contract.
2. **State the tie-break** wherever two outcomes compete.
3. **Label weak signals as weak.** Every field you pass is one the model may
   over-weight.
4. **Put the content in the state, not the question.** The messages to judge
   go in `state`; the question only points at them.

[`jev-best-practices.md`](jev-best-practices.md) covers designing and measuring
one.

## Anti-patterns

- A rule with no condition ("be proactive").
- A wall of prohibitions with no replacement action.
- The same rule twice in different words.
- A developer's concern (tone, domain, workflow) added to Rally's preamble.
- A tool, person, or server named in fixed prose.
- Text a person typed placed in the instructions.
- A per-request value in the instructions.

## Testing

Tests run the server against a fake upstream and assert on what the upstream
received. The current ones:

- `packages/server/test/stateless.test.ts` ("neutralizes an author tag a person
  typed…") sends a forged `<rally_author>` and asserts it arrives escaped. A new
  place that puts a person's text in front of the model belongs in a test like
  it.
- `stateless.test.ts` ("hands Maya's personal tool to Maya's turn…") asserts the
  refusal sentence the model reads. Assert any line you would be alarmed to
  lose.
- `packages/server/test/compact.test.ts` asserts the summary reaches the
  instructions in `<rally_summary>`.

## Changing a shipped prompt

A prompt change changes every developer's agent at the next deploy, and every
self-hoster's when they upgrade. Before landing one:

- Re-read the parts you did not touch, looking for a rule that now contradicts
  yours.
- Check the case with no person to tell: a refusal with no `speaker` says "Say
  so in your reply".
- Update the document that owns the behavior, usually
  [`rally-server.md`](rally-server.md), in the same change.

## Checklist

- [ ] Every rule is decidable by a medium model, with its conditions named.
- [ ] Competing rules have a stated tie-break; exceptions sit beside their rule.
- [ ] Every prohibition is paired with the action that replaces it.
- [ ] Each thing is said once.
- [ ] Rally's text covers only what reading the room needs.
- [ ] No list of things that change; tools are named only where the prompt owns
      their use.
- [ ] No internal jargon.
- [ ] A person's text stays out of the instructions and is escaped.
- [ ] Nothing per-request in the instructions; order and truncation are
      deterministic.
- [ ] A test asserts what the upstream receives.
