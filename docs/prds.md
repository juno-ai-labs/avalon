# Product requirement documents

This document defines **where a product requirement document lives, how its
folder is named, and how its state is recorded**. Read it before writing a PRD,
before advancing one, and before citing one as current guidance.

A PRD here is a *point-in-time* document: it argues for a change, defines its
scope, and records the decisions taken while it was built. It is not the lasting
reference for the subsystem it created; that is the matching document in
[the documentation index](README.md), which is updated alongside the code long
after the PRD is finished.

One PRD is the exception and stays current: [the Rally implementation
brief](PRDs/2026-08-05_avalon-implementation-brief/prd.md), the standing product
contract for what Rally *is*. Everything else under `docs/PRDs/` covers one
proposed change and stops being edited once it is complete. The brief keeps its
own shape: it is the contract every later PRD is written *against*, not an
instance of the form below.

## Where a PRD lives

Every PRD is a **folder** under `docs/PRDs/`, named:

```
<yyyy>-<mm>-<dd>_<kebab-case-short-description>
```

For example:

```
docs/PRDs/2026-12-17_multi-person-agent-api/prd.md
```

The date is the day the PRD was **created**, and it never changes: not when work
starts, not when it ships, not when something replaces it. Nothing else in the
name changes either, so a link to it never breaks and a directory listing sorts
into a record of what the product has proposed.

One folder is one PRD. A change large enough to split becomes several folders
that link to each other.

## `state.md`

**Where a PRD has got to is recorded in `state.md`, not in the folder name.**
Every PRD folder has one. It opens with this checklist (these three lines, in
this order, worded this way), and the only thing that may follow is a short
note. There are three kinds of note: the supersession or abandonment note and
the partial note, both described under
[Abandoned and superseded PRDs](#abandoned-and-superseded-prds), and the
standing-contract note, which only [the implementation
brief](PRDs/2026-08-05_avalon-implementation-brief/state.md) carries.

```
- [ ] planned
- [ ] in progress
- [ ] completed
```

The boxes are **cumulative**: a PRD being built has both `planned` and
`in progress` ticked. So a PRD under construction reads:

```
- [x] planned
- [x] in progress
- [ ] completed
```

and a shipped one has all three ticked.

Approval is a review gate, not a fourth state. A PRD is approved when the pull
request that adds it is reviewed and merged. It stays `planned` until
implementation starts. Write any `plan.md` in a later change, never in the pull
request that writes the PRD.

Advancing a PRD is ticking a box, in the commit that makes it true:
`in progress` when the first implementing change lands, `completed` when the
last one does.

`state.md` is the **only** record of state. Do not restate it in the PRD body,
the documentation index, or the folder name.

### Abandoned and superseded PRDs

A PRD replaced by a newer one, or dropped without being built, never reaches
`completed`. Leave its boxes as they stand and add a line beneath the checklist
saying what happened, with a link:

```
- [x] planned
- [ ] in progress
- [ ] completed

Superseded by [`<yyyy-mm-dd>_<successor>`](../<yyyy-mm-dd>_<successor>/prd.md).
Design only, no code shipped. Do not build against this PRD.
```

That line is what stands between a future reader and a design that was
deliberately dropped, so make it unambiguous. The successor's PRD points back
at what it replaced.

A PRD only part of which was replaced or deleted, completed or still
`in progress`, gets the same kind of note. The note names the goals that still
hold, says what went and which PRD took it, and links the document that owns
what survives.

## Completed PRDs are frozen

**Once `completed` is ticked, the PRD is not edited again.** Its value is that a
later reader can trust it to say what was believed and agreed then, not a
version quietly reconciled with what shipped. The same holds for an abandoned
PRD from the moment its `state.md` says so.

If the shipped system drifts from a completed PRD, record the drift in the
document that owns the area, not by editing the PRD. If the direction changes,
write a new PRD.

Two edits are still allowed on a frozen PRD, because they are about *finding* it
rather than its content: adding or correcting the note in `state.md`, and fixing
a link that broke when another document moved.

[The implementation brief](PRDs/2026-08-05_avalon-implementation-brief/prd.md) is
the exception to all of this. It is the standing contract, edited whenever the
contract changes.

## Files inside the folder

| File | Purpose |
| --- | --- |
| `prd.md` | **Required.** The PRD itself: the problem, goals and non-goals, the proposed behavior, and the decisions. Other documents link to this file. |
| `state.md` | **Required.** The state checklist, plus a note where one applies. Nothing else. |
| `plan.md` | The phased build checklist, with an acceptance gate per phase. Write it only after approval, and only when sequencing matters. |
| `design.md` | Detail too heavy for the PRD body: wire shapes, schemas, protocols, migration strategy. |
| `acceptance.md` | The record of running the PRD's acceptance list: what ran, on which models, and what was left undone. |
| `research.md` | Prior art, provider behavior, or investigation that informed the PRD but is not itself a proposal. |
| `README.md` | Only for a folder that has grown into a bundle: a short map of which file is actionable. |

Anything else follows the same shape: lower-kebab, `.md`, named for its role.
Split a file out when carrying it hurts the PRD body; keep everything in
`prd.md` otherwise.

## The PRD header

Every `prd.md` opens with an H1 title and then a blockquote, before any other
prose:

```markdown
# Multi-person agent API

> Created 2026-12-17.
>
> Rally stops being an app and becomes an open source API server: inference
> and agent sessions for conversations with two or more people and one agent.
> Wire shapes are in [`design.md`](design.md).
```

It carries the creation date, a one-line scope, and links to the companion
files and the documents a reader needs beside it. If an approved PRD later gains
a `plan.md`, add its link here in the same change.

**No state and no owner in the header.** State lives in `state.md`; an owner
line goes stale the day someone changes teams, and the commit history says who
wrote it.

## The sections of a PRD

A PRD body is Markdown `##` headings in the order below. The first seven are
**required**; the rest are included when they apply and omitted entirely when
they do not. A required section with nothing to say keeps its heading and gets
`N/A: <reason>`, so a reader knows the question was asked.

Sections 1 to 6 are written before the build. Section 7, the **Decision log**,
is the one part that grows while the PRD is `in progress`.

### Required sections

1. **Summary**: one or two paragraphs on what changes, for whom, and what
   becomes possible. Someone who reads only this should know whether the rest
   concerns them. Lead with the outcome a developer or user would notice, not
   the mechanism.

2. **Motivation**: the case for making the change *now*: the problem someone
   hit, how often, and what leaving it costs. Cite the evidence: a request, an
   incident, a measurement. A reviewer who was not in the room should agree
   there is a problem before reading a word about the solution. "It would be
   nice" is not motivation.

3. **Goals**: what the change must achieve, as a numbered list of outcomes, not
   tasks. Each should be specific enough to say later whether it happened. "In
   both shapes a developer names the people in the conversation and the author
   of each message" is a goal; "add a participants field" is a task.

4. **Non-goals**: what the change explicitly does *not* cover, numbered, each
   with the reason and whether it is deferred or rejected outright. An unstated
   non-goal is the thing that gets built anyway, and the thing a reviewer argues
   about for a week.

5. **Product behavior**: the proposed behavior in enough detail to build
   against: the endpoints, request and response shapes, events, and what
   happens in each case, including errors. Use the product's real vocabulary
   (participant, author, session, turn, addressing, personal tool) so the PRD
   and the product use the same words. Where behavior is conditional, give the
   condition.

6. **Impact on the product contract**: how the change sits against [the Rally
   implementation brief](PRDs/2026-08-05_avalon-implementation-brief/prd.md).
   Most PRDs write "none: this refines behavior within the existing contract",
   and that one line forces the author to check. If the change *does* move the
   contract (who a participant is, what the agent may do, who holds authority),
   say exactly which clause moves and why. That is a bigger conversation than
   the feature, and it belongs at the top of it.

7. **Decision log**: what was decided *after* the PRD was agreed, added as the
   build proceeds. While the PRD is `planned` the heading reads `None yet.`

### The decision log

Implementation always disagrees with the plan somewhere. A goal costs ten times
what it looked like, a behavior collides with something the author did not
know, a reviewer proposes something better. The PRD says what was intended, the
diff says what was built, and only the log says *why they differ*.

**Update it in the same change that acts on the decision**, not at the end of
the build when the reasoning has gone.

Each entry is a `###` heading with the date and a one-line claim, then three
fields:

```markdown
## Decision log

### <yyyy-mm-dd> — <one-line claim>

**Decided:** <what was decided>

**Why:** <what forced it, in terms of the PRD's goals>

**Changes:** <the goal, non-goal, or design decision it moves, or "nothing in
the agreed scope">. Shipped in #<n>.
```

- **Append only.** Never rewrite or delete an entry, and never edit sections 1
  to 6 to match a later decision. Those sections are the proposal as agreed; the
  log records everything that moved afterwards.
- **A reversal is a new entry**, dated the day of the reversal, naming the entry
  it overturns.
- **Say what it changes** in the PRD's own terms, and link the pull request that
  carried it.
- **Cutting scope is a decision.** A goal that quietly does not ship is the most
  common thing this section exists to catch. Record it, with what would have to
  be true to pick it back up.

| Decision | Where it goes |
| --- | --- |
| The PRD's goals, behavior, or contract move | The decision log. |
| How the shipped system now behaves, lastingly | The document that owns the area. The log says *why it changed*; that document says *what it is*. |
| An internal implementation choice with no product consequence | The pull request description, under **Key design decisions**. |

The log freezes with the rest of the PRD when `completed` is ticked. Before
ticking it, read back through the log and make sure every lasting consequence
has landed in the document that owns the area.

### Optional sections

- **Key design decisions**: decisions taken *while writing the PRD* that a
  reader might second-guess, numbered, each with its reason *and* the
  alternative rejected. Recording the road not taken stops the same debate
  reopening. Decisions taken *after* agreement go in the decision log.
- **Data model**: the tables and columns the change implies, and whether
  existing rows need backfilling. Sketch level is fine; the migration is the
  authority.
- **Security and trust model**: the trust surface the change opens or closes:
  API keys, credential storage, who may use a tool, untrusted model, upstream or
  MCP payloads, and where secrets live. **Required in spirit** whenever the
  change touches any of those.
- **Agent behavior**: what the agent is given, which tools it gains, what it may
  not do, and what the model reads when a call is refused. **Required whenever
  the change adds or changes a tool or any text Rally sends to a model.** For
  each tool Rally provides, give its model-visible name and description, its
  exact input and output shapes, where each id or value it needs comes from, and
  every failure with a stable code and the sentence the model reads, including
  the next action. Hold the text to [`writing-prompts.md`](writing-prompts.md).
- **Provider configuration**: any OpenRouter, Stripe, Cloudflare, or Postgres
  provider setting that must change outside the repository, and what breaks if
  it is not applied first.
- **Rollout**: phases, migration order, what a self-hoster must do on upgrade,
  and how the change is turned off if it goes wrong. **Required in spirit for
  any change a developer or user can see.** The default is that a change ships
  to everyone on merge, with no flag; write to that default and say so. A change
  ships behind a flag only when an engineer explicitly asks for one, and then
  this section names it and its default.
- **Acceptance**: how anyone can tell the PRD is done: the requests to send and
  what each must return.
- **Open questions**: what is undecided and what each answer would change. An
  open question that blocks the build says so. Delete each one when it is
  resolved; the resolution goes in **Key design decisions** or the decision log.

### Conventions

- Markdown `##` per section; `###` beneath only when a section has parts.
  Numbered lists for goals, non-goals, and decisions, so a reviewer can cite
  "non-goal 3".
- Present tense for proposed behavior ("a developer names the participants…"),
  as though it exists.
- Real names for endpoints, fields, tables, and options.
- Length follows the change. Move anything longer than the argument it supports
  into `design.md`.

### Skeleton

```markdown
# <Title>

> Created <yyyy-mm-dd>.
>
> <one-line scope, companion links>

## Summary
## Motivation
## Goals
## Non-goals
## Product behavior
## Impact on the product contract
## Decision log              <!-- `None yet.` until the build starts -->

## Key design decisions      <!-- optional -->
## Data model                <!-- optional -->
## Security and trust model  <!-- optional -->
## Agent behavior            <!-- required when adding or changing a tool or model-facing text -->
## Provider configuration    <!-- optional -->
## Rollout                   <!-- required for a visible change -->
## Acceptance                <!-- optional -->
## Open questions            <!-- optional -->
```

## Relationship to the rest of `docs/`

- **PRDs are not registered one by one in [the documentation
  index](README.md).** This document is the `docs/PRDs/` tree's only entry
  there, the implementation brief included; the folder listing is the tree's own
  index.
- **A PRD does not replace the subsystem document.** When a PRD ships, the
  behavior it introduced is described in the document that owns the area,
  updated in the same change as the code, per [the agent rule
  sheet](../AGENTS.md). If no document covers the new subsystem, add one to the
  shape in [`module-documents.md`](module-documents.md) and register it. Once
  the PRD freezes, that document's changelog is where the reasoning continues.
- **A subsystem document may cite a PRD** for the reasoning behind a decision.
  Link the folder's `prd.md` by its full path; the path is stable for the life
  of the PRD.
- **A pull request implementing a PRD** links to it from its **Motivation**
  section, per [`pull-requests.md`](pull-requests.md).

## Creating one

1. Pick today's date and a short kebab-case description. Create
   `docs/PRDs/<yyyy>-<mm>-<dd>_<description>/prd.md`.
2. Add `state.md` beside it with the checklist, `planned` ticked.
3. Write the title, then the header blockquote: creation date, one-line scope,
   companion links.
4. Write the body against [the sections above](#the-sections-of-a-prd): the
   seven required ones in order, then the optional ones that apply. Start with
   **Non-goals** if the scope is contested. **Decision log** starts as
   `None yet.`
5. If the PRD adds or changes a tool or model-facing text, complete **Agent
   behavior**.
6. Split out `design.md` or `research.md` if the body carries material that
   belongs there.
7. Tick `in progress` in the commit where implementation starts. From then on,
   add a decision-log entry in the same change as each decision that moves the
   scope, the behavior, or the contract.
8. When it ships, tick `completed`, check that the subsystem documents describe
   what shipped, and stop editing the PRD.
