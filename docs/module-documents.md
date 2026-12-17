# Module documents

This document defines **when an architecture or a large module gets its own file
in `docs/`, what that file must contain, and how its changelog is kept**. Read it
before creating one, and before making a substantial change to a module that
already has one.

A module document is the lasting reference for one subsystem: what it is, how it
works, and what must stay true about it. It is the opposite of a
[PRD](prds.md), which argues for a change at one point in time and freezes when
that change ships. A PRD says what we decided to build; a module document says
what exists, and it is edited for as long as the module lives.

Its last section, [the changelog](#the-changelog), matters most and is skipped
most often. The code says what the module does and the diff says what changed;
**only the changelog says why**. Every rule below about it exists because that
reasoning is the first thing lost and the most expensive to rebuild.

## When a module document is required

**Create or update a module document in the same change that creates or
substantially edits an architecture, engine, or large module.** Not in a
follow-up: the reasoning does not keep.

A thing needs its own document when any of these is true:

- It spans more than one file, package, or deployment surface, so no single file
  read top to bottom explains it.
- It owns state, a lifecycle, a protocol, a schedule, or a cache: behavior over
  time a reader cannot infer from a signature.
- It has invariants an outsider can break without their tests failing.
- It needed a design discussion, or its implementation went somewhere a
  competent engineer would not have guessed first.
- You find yourself writing a long comment explaining *why* rather than *what*.
  Write the document and leave the comment a pointer.

Rule of thumb: if a reviewer needs more than a paragraph of context before the
diff makes sense, the context belongs in `docs/`.

### What does not get one

- **A component, a helper, a bug fix, a rename.** Local code understood by
  reading it.
- **Anything an existing document already owns.** One module, one owner: extend
  [`rally-server.md`](rally-server.md) rather than adding a second document
  about the server. Split a document only when a separate subsystem has grown
  inside it, and say so in both files.
- **A point-in-time proposal.** That is a [PRD](prds.md).
- **A house specification or a process guide.** [`prds.md`](prds.md),
  [`pull-requests.md`](pull-requests.md), [`dev-environment.md`](dev-environment.md),
  [`sandbox.md`](sandbox.md), and this document describe how we work rather than
  a part of the running product. They are registered like everything else, but
  they are not module documents and carry no changelog.

## Where it lives and what it is called

One module, one file, directly in `docs/`:

```
docs/<lower-kebab-name>.md
```

Name it the way the team says the subsystem aloud, such as `session-store.md` or
`code-mode.md`, so a person searching for it guesses the filename. `README.md`
keeps its conventional name.

**An applied migration file is never edited**, not even a comment that names a
document's old path. "No edits" can be checked at a glance; "no edits that
change behavior" invites a judgment call on the one kind of file where being
wrong is expensive. A stale comment is the accepted cost.

**Register it in [the documentation index](README.md)** in the same change, in
the table that matches its area, with a line saying when to read and update it.
An unregistered document is one nobody finds and so nobody updates.

## The sections of a module document

A module document opens with an H1 title and one or two orienting paragraphs
under no heading: what the module is, what it promises the rest of the system,
and what a reader arriving from a search needs before the first `##`. No
creation date and no owner: dates on a living document mislead, and an owner
line goes stale. The commit history knows who wrote it.

Then Markdown `##` headings. Seven are **required**: the six below, in this
order, and the **Changelog**, always last. Optional sections go between them and
are omitted entirely when they do not apply. A required section with nothing to
say keeps its heading and gets `N/A: <reason>`, so a reader knows the question
was asked.

### Required sections

1. **Where the code lives**: the map from the document to the source: the entry
   points, and the one place each shared decision is made. A table of path to
   responsibility beats prose. Name the file that is the single source of a
   thing (`packages/server/src/errors.ts` builds every error response the server
   returns) so the
   next person extends it rather than building a second one.

2. **How it works**: the mechanism, in the order a reader needs it: what
   triggers it, what it does, what it writes, what happens next. Present tense,
   describing the system as it is.

3. **Invariants**: the rules that must hold, each with **the consequence of
   breaking it**. "A personal tool runs only in a turn started by its owner's
   message, so one person's credential never acts for another" is an invariant;
   "refusals are built in `tools.ts`" is trivia. Write it for someone about to
   do something you did not foresee. Where an invariant has a guard, name it: a
   lint rule, a type, a runnable test that exercises the behavior, or "verified
   by hand, no automated guard". A test that reads a source or config file and
   asserts on its text is not a guard; see
   [`testing.md`](testing.md#what-to-test-and-what-not-to).

4. **Boundary**: what the module owns, what it exposes, what it depends on, and
   who may call it. Include what it deliberately does **not** do, with a pointer
   to the document that owns that instead.

5. **Failure modes and limits**: what happens when a dependency is down, a
   budget runs out, a payload is malformed, or a race is lost: what the caller
   sees, what is retried, what is dropped, and the numeric limits (leases,
   sizes, counts, timeouts). This answers the question otherwise asked as a bug
   report: *is this deliberate?*

6. **Testing**: which suites cover the module and how to run them, the fixtures
   or doubles involved, and the traps. If a test needs setup that is not obvious
   (a database reset, a clock stubbed), say so; that is how the next person
   avoids a [flaky test](../AGENTS.md#flaky-tests).

7. **Changelog**: required, always last. See [The changelog](#the-changelog).

### Optional sections

Include these when they apply, between **Testing** and **Changelog**:

- **Data model**: the tables and columns the module owns and how rows are keyed.
  The migrations stay authoritative; this is the module's view of them.
- **Security and trust model**: what the module treats as untrusted, which
  credentials it can reach, what it validates.
- **Operations**: what to look at when it misbehaves in production: the logs,
  the queries, the manual recovery.
- **Performance and cost**: the budget the design is built to, and the
  arithmetic behind it, where a later change could quietly break it.
- **Open questions**: what is undecided and what each answer would change.
  Delete each one when it is resolved; the resolution becomes a changelog entry.

### Conventions

- Present tense, describing the system as it is. A body written as history ("we
  used to poll, then we…") has stopped being a reference; history is the
  changelog's job.
- Real names for files, tables, endpoints, and options, so a reader can find
  them.
- Explain the reasoning inline where a design looks arbitrary. One clause of
  *why* beside the *what* prevents more damage than a paragraph elsewhere.
- Length follows the module. A document longer than the thing it explains
  belongs in a PRD's `design.md`.

### Skeleton

```markdown
# <Module>

<one or two paragraphs: what it is, what it promises, who should read on>

## Where the code lives
## How it works
## Invariants
## Boundary
## Failure modes and limits
## Testing

## Data model               <!-- optional -->
## Security and trust model <!-- optional -->
## Operations               <!-- optional -->
## Performance and cost     <!-- optional -->
## Open questions           <!-- optional -->

## Changelog                <!-- always last -->
```

## The changelog

**Every module document ends with a running changelog that records what
changed and why.** This is the most valuable section in the file.

It is built for someone, a person or a model, about to change this module a year
from now. They can read the code and the diff. What they cannot recover is the
pressure that produced the design: the failure that ruled out the obvious
approach, the alternative tried and dropped, the constraint invisible from
inside this file. Without it they will "clean up" the odd-looking thing, ship the
simplification already rejected once, and rediscover the outage behind it.

Write every entry for that reader. They do not have the ticket, the pull
request, the thread, or you.

### The shape of an entry

Entries are `###` headings under `## Changelog`, **newest first**, each with a
date and a one-line claim, then these fields:

```markdown
## Changelog

### <yyyy-mm-dd> — <one-line claim about the module>

**What changed:** <one or two sentences of behavior, in the module's own words>

**Why:** <the pressure that forced it: what broke, how often, what it cost,
what was measured, what constraint appeared>

**Considered and rejected:** <the alternative a reader will propose next, and
why it did not survive>

**Consequences:** <what a future change must respect, what got worse and was
accepted, what to watch>

Shipped in #<n>. Design: `docs/PRDs/<folder>/prd.md`.
```

The [`session-store.md`](session-store.md) changelog is a real one to read.

- **What changed**: behavior, not a file list. Filenames get renamed out from
  under an entry, and a reader who wants the diff has the pull request link.
- **Why**: **the required field, and the one to spend effort on.** It must stand
  on its own after the ticket, the thread, and the author are gone.
  "Refactor", "cleanup", "simplification", and "as discussed" are not reasons;
  they are the absence of one. If the old design was wrong, say what was wrong
  with it, plainly.
- **Considered and rejected**: the road not taken and why. Required whenever a
  real alternative existed, because it is exactly what the next person will
  propose.
- **Consequences**: what this constrains from now on. This turns the entry from
  history into guidance.

Close with a one-line trailer naming the pull request, and the PRD or issue
where one exists.

The entry is written before the pull request exists, so its number is not yet
known. Write the four fields on the branch and add the link once the pull
request is open. The entry stays open for revision until merge (see
[Rules](#rules)); after that, **filling in or correcting the trailer is the one
edit a frozen entry allows**, the same carve-out
[`prds.md`](prds.md#completed-prds-are-frozen) makes for a frozen PRD.

### What earns an entry

Not every commit, and not most. The test: **would a competent engineer, seeing
this code fresh, plausibly undo it, and be wrong to?** If yes, write the entry.
If the diff explains itself, do not.

The bar is high because the section only works while it is short. A reader who
stops after three entries should have read the three that matter most. The two
common failures are an entry that records what the diff already explains, and an
entry that repeats one already in the same document.

Always worth an entry:

- A design or mechanism replaced, or an approach dropped after it was tried.
- A new invariant, or an old one removed or relaxed.
- A boundary moving: the module taking something on or handing it off.
- A limit, lease, or budget changed, with the number and where it comes from.
- A deliberate trade-off, especially one that leaves a rough edge because the
  alternative was worse.
- Scope cut. Planned work that quietly did not happen is the most common thing
  this section exists to catch. Record what would have to be true to pick it up.
- A fix for a production incident, with what actually broke.

Never worth an entry, however large the diff:

- **A rename**, unless it leaves a compatibility constraint behind (an export
  kept for an old caller, a stored key still read). The entry is then about the
  constraint.
- **A typo, wording, or formatting change.**
- **A dependency bump or tooling change**, unless it narrowed a contract the
  module relies on.
- **A test-only or CI-only change.** Coverage is recorded in **Testing**.
- **Documentation-only work**: a body catching up with the code, a
  clarification, a fix to an earlier entry's wording. Fix the body; do not log
  that you fixed it.
- **Rebase and merge bookkeeping**: a renumbered migration, a restored file, a
  repaired heading.
- **A bug fix that changes no invariant** and had no production incident behind
  it.
- **A "review fixes" list.** Review changes the entry for the change under
  review.

Two tests catch the rest. If **Why** would say nothing **What changed** did not,
there is no entry. If **Consequences** would say nothing changes for the next
person, there is no entry.

### Granularity

- **One entry per pull request per document.** A pull request that makes several
  changes to one module writes one entry with several paragraphs. Commits and
  review rounds are how it got written; the record does not show the seams.
- **A cross-cutting change has one owning document.** The full entry goes in the
  document that owns the mechanism that changed. Other documents update their
  body, and get an entry only if the change moved *their* boundary or
  invariants: a short one pointing at the owner's entry.
- **The four fields are required.** An entry that cannot fill them is a pull
  request description.

### Rules

- **Add the entry in the same change that makes it true.** A changelog written
  at the end of the build is written from memory, and memory loses the *why*
  first.
- **Newest first**, so a reader who stops after three has read the three most
  likely to matter.
- **Open until merge, frozen after.** While the pull request is open, its entry
  is revised freely. Once it merges, never rewrite or delete the entry, and
  never edit it to agree with a newer decision. An entry that turned out wrong
  is still the true record of what was believed. The trailer is the sole
  exception (see [The shape of an entry](#the-shape-of-an-entry)).
- **A reversal is a new entry**, dated the day of the reversal, naming the entry
  it overturns and why the first answer did not hold.
- **Never invent a why.** When you change a module whose reasoning you do not
  know, record your own reasoning and say plainly what you inherited: "the
  previous behavior's motivation is not recorded". A guessed reason is worse
  than none, because the next reader cannot tell it from a real one.
- **Keep the body current in the same change.** The body says what is true now;
  the changelog says why it became true. Neither replaces the other.
- **Length follows consequence.** Three lines for a limit change, a dozen for a
  design replaced. An argument that outgrows the section belongs in a PRD that
  the entry links to.
- **Consolidation is a deliberate pass, not a habit.** If the rules drift, fix
  the rules and run one pass over every changelog; do not prune piecemeal.

### Starting one

When you create a module document, the changelog starts with one entry dated
that day, saying **why the module exists at all**: the problem it was built for
and the shape it was given. Every later reader starts from it.

When you add a document to a module that already exists, the first entry says
so and starts from the present:

```markdown
## Changelog

### <yyyy-mm-dd> — Document created

**What changed:** Nothing in the code. This document describes the module as it
stands today.

**Why:** <why a description was needed now>

**Consequences:** Changes from here carry an entry. The reasoning behind earlier
decisions is not recorded and was not reconstructed; `git log` and the linked
PRDs are what exist.
```

A document that already exists without a `## Changelog` grows one on the next
substantial change. That first entry **is** the change, written in full, and its
**Consequences** say that the reasoning behind everything earlier is not
recorded. Do not open with a `Document created` entry for a document not created
that day, and do not mine `git log` for motives to back-fill.

### What belongs somewhere else

| The thing you are writing | Where it goes |
| --- | --- |
| Why this module changed, and what that constrains | The module document's changelog. |
| What the module is and how it behaves now | The module document's body. |
| A proposal for a change not yet built | A [PRD](prds.md) under `docs/PRDs/`. |
| A decision that moved a PRD's goals or scope while it was being built | That PRD's [decision log](prds.md#the-decision-log). The module's changelog carries the lasting consequence. |
| An internal choice with no consequence for anyone changing the module | The pull request description. |

## Working with one

**Creating a module:**

1. Create `docs/<lower-kebab-name>.md` with the title, the orienting paragraphs,
   the six required sections, and `## Changelog` beneath them.
2. Register it in [the documentation index](README.md) with a scope line.
3. Write the first changelog entry: why the module exists, and what was rejected
   on the way to this shape.
4. Name the document in the pull request's **Related or new documentation**
   section, per [`pull-requests.md`](pull-requests.md).

**Changing a module that has a document:** update the body and add a changelog
entry, both in the same change as the code. A pull request that changes a
documented module's behavior and touches neither is incomplete.

**Changing a module that has no document:** if the change crosses the threshold
above, write the document as part of it. Describe the whole module as it stands,
not only the part your diff touched, and start the changelog from the present.

## Relationship to the rest of `docs/`

- [`README.md`](README.md) is the registry. Every module document appears there,
  and the root [`README.md`](../README.md) deliberately lists none.
- [`prds.md`](prds.md) covers point-in-time proposals. When a PRD ships, the
  behavior it introduced is described in the module document that owns the area;
  a module document may cite a PRD for the reasoning behind a decision.
- [`pull-requests.md`](pull-requests.md) governs the description that carries a
  change. The pull request explains the change to a reviewer today; the module
  document explains the module to a stranger in a year.
- [`rally-server.md`](rally-server.md) is the map of the server's code. A new
  module inside it gets its own file and a row in that map.
