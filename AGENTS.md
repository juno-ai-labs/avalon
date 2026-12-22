# Agent instructions

This is the project-wide rule sheet for AI coding agents, exposed as `CLAUDE.md`
through a symlink. Keep it short: it is read in full at the start of every
session, so detail belongs in `docs/` behind a pointer.

## Names

**Rally** is the product: an open source inference and agent API for
conversations with two or more people and one agent. **Avalon** is its
internal code name and the repository's name; it is not a user-facing name.
**Juno AI Labs Inc** (informally **Juno Labs**) is the company. The open
source server is the primary product; the hosted platform is how Juno takes
it to market and funds it.

## How we build

**We design using a platform mindset**. We build simple & generic re-usable building blocks that are combined into complex and emergent behavior. For example: Lego Blocks are simple in that they have a set number of modular sizes but these simple shapes can be combined to build anything as they are modular.

Before you begin see if there is one or more individual primitives that can be built that can be combined to expose the more complex final behavior. Investigate if current primitives can be re-architected or de-composed into better primitives.

Always have a platform mindset. You can always make a simple thing more complicated but never make a complex thing simpler.

Prize **low latency**: the time from a developer's request to the first byte of the agent's answer, and every round trip to the database on that path. A session turn makes one store read and one store write before the model is called, and a test counts them. Keep an eye out for over-engineering and over-validating, trust the platform foundations to be correct and prize low latency instead of double checks. _Low latency is a goal._

## Keeping the Legion up-to-date

If you have a Slack connector available start a thread in Channel #firehose-agents (use the channel configured in your team) when you start a working in a new session (not when you open a new session as that is too early and you don't understand your task but once you start on your actual task). Then keep sending updates to that thread every 30-60 minutes based on the complexity and size of the task.

If you are only doing (code) review then do not start a thread or send updates.

## Where we are

**Rally is a seed-stage startup iterating quickly, and the right engineering
decision here is often not the one that would be right at scale.** There is no
load history, no metrics stack, and no capacity model. Treat that as a constraint
on how a decision is made, not as something to engineer around:

- **Build for the product that exists.** No sharding, caching layer, priority
  queue, or abstraction for a second implementation nobody has asked for.
- **Never gate a decision on measurement nobody here can produce.** Reason from
  the platform's published limits and arithmetic, prefer the option that is
  cheapest to reverse, and let the platform's own failures (an overloaded
  error, a refused connection) be the monitoring.
- **Prefer the failure you will notice** over the one that needs tooling we do
  not have in order to find.
- **A defensive limit is a decision, not a detail.** Adding a cap, a ceiling, a
  timeout, or a cooldown needs a justification, and its _number_ is the team's to
  set rather than yours to guess — write the guard open and hand the number back.
  [`docs/adding-security-defensive-and-other-limits.md`](docs/adding-security-defensive-and-other-limits.md)
  is the rule, and it applies to any limit you are about to type.

**None of this is licence to skip the rules below.** Speed at this size comes
from not paying for the same thing twice: the quality gates take minutes, a flaky
test left alone costs somebody a day, and a change whose _why_ was never written
down gets relitigated by whoever touches it next — which, on a team this small,
is soon, and is probably you. Move fast on _what_ gets built. Do not move fast on
whether it works, or on whether the next person can follow it.

## Platform

Rally is a `fetch` handler (`packages/server`) that runs on Cloudflare
Workers and on Node, over Postgres. `apps/self-host` is the template a
self-hoster deploys; `apps/platform` is Juno's hosted deployment with
accounts, keys and credits; `apps/console` is its web console. Code Mode
needs Cloudflare's Worker Loader and is absent on Node. There are no Durable
Objects and no D1 by founder decision: their start time is too slow for an
API. Read [`docs/rally-server.md`](docs/rally-server.md) before changing the
server.

## Tool execution product policy

**Rally never asks a human to confirm an individual tool call.** No approval
dialogs, confirmation queues or execution pauses, and no model instructions
asking permission before a call. Every call is authorized against the acting
participant, can be rewritten or refused by the `beforeToolCall` port, and is
an event in the session's log. A call a participant may not make is refused
by name, with the owner named, so the person who may make it can ask
(`rally:refused_call`); the tool is not hidden.

## Environment

**Read [`docs/dev-environment.md`](docs/dev-environment.md) at the start of every
session, before running a setup, server, or browser-automation command.** It
covers installing dependencies, the local Postgres (`pnpm db:start`), running
the server on Node and on Workers, and running the hosted platform.

## Quality gates

Run `pnpm lint` and `pnpm typecheck` locally as well. Both cache, so a warm run
is seconds and there is nothing to scope. Tests are the one to scope: run the
ones that cover what you touched, and
[`docs/testing.md`](docs/testing.md#how-much-to-run) says when a full run is
worth it. `pnpm test:scripts` covers the repository's own `scripts/`.

CI runs lint, typecheck with `pnpm build` (the Worker bundles), and every
package's tests against a Postgres service. CI runs cold; cache limits are in
[`docs/dev-environment.md`](docs/dev-environment.md#quality-gate-caches).

## Writing tests

**Read [`docs/testing.md`](docs/testing.md) before adding a test.** It maps the
suites to what each one can prove, and holds the rules below.

- **Default to the real pipeline.** Server and platform tests run on Node
  against a real Postgres with the checked-in migrations; Code Mode's test runs
  the built Worker on workerd. A double stands in only for what _cannot_ run
  here: OpenRouter (`FakeUpstream`), Stripe (`FakeStripe`), a third party's MCP
  server (`EchoMcpServer`). Never for setup that was inconvenient.
- **A new store adapter passes the guarantee suite.** `storeGuarantees` in
  `@rally/server/store-suite` is the contract; see
  [`docs/session-store.md`](docs/session-store.md).
- **A test runs the subject and asserts its observable output against a
  literal.** It never asserts on the text of a source, stylesheet, HTML or
  config file, a mock's own value, or a constant against itself.
  [`docs/testing.md`](docs/testing.md#what-to-test-and-what-not-to) has what to
  do instead, including when no runnable test is possible.
- **Prove every integration test can fail.** Break the behavior it covers with
  one edit in the production code, the way production would break it (a
  dropped write, a skipped check, a stale read), watch that test fail for the
  reason its name claims, then revert. Flipping the literal the assertion
  mirrors proves nothing. Unit-level tests, where that is the only break
  available, are exempt. Prove each behavior once and re-run only that one
  file. [`docs/testing.md`](docs/testing.md#prove-the-test-can-fail) has the
  scope and the catalogue of assertions that survive a break.
- **Never test CI or deployment configuration.** No test reads a workflow file
  or a Wrangler config; the run and the deploy are their test. Code that
  decides about data (migration tooling) is still tested as code.
  [`docs/testing.md`](docs/testing.md#do-not-test-ci-or-deployment-configuration)
  has why.

## Flaky tests

**A test that fails once and passes on a rerun is a defect in the test or the
code under it — fix it in the change that encountered it, whoever wrote it.**
Rerunning until green, skipping it, or setting `retry` in a Vitest config hides
a real race that will fail for someone else; none of those are an accepted
resolution here.

- Reproduce it first, in isolation and in bulk, capturing the output to a file
  as the section below requires — the failing iteration is the evidence, and it
  is the one that gets truncated away. `--filter … exec` runs in the package
  directory, so the path is package-relative; pasting the repo-relative path a
  failure reports fails as `No test files found`, naming the file rather than
  the working directory:

  ```bash
  (for i in $(seq 20); do
     pnpm --filter @rally/<pkg> exec vitest run <path-within-the-package> \
       || { echo "failed on run $i"; exit 1; }
   done) &> /tmp/flake.log
  ```

  The subshell makes the loop exit nonzero on the first failing run rather than
  reporting the success of `break`, and the iteration number characterizes how
  often the flake fires. Add `--sequence.shuffle` to catch a test that depends
  on another in the same file having run first; cross-file interference only
  appears in a suite-wide rerun, where `--no-file-parallelism` isolates it.

- Confirm the fix by looping the test again, then run the full `pnpm test` once
  more before calling the change done. This is the deliberate exception to
  [how much to run](docs/testing.md#how-much-to-run): cross-file interference is
  what makes a flake, and a narrow run is where it hides.
- Fix the cause. A flake rooted in code the change does not touch may be left
  unfixed — only then, and only if it is named in the report and the pull
  request description. Never leave an intermittent failure unmentioned.

## Naming a schema failure

**A rejection that reaches a log, an error response, or an operator must name
the field it rejected.** A `ZodError` knows exactly what was wrong and where;
a boundary that reduces it to `invalid_request` or `internal_error` throws that
away, and each such boundary costs a separate diagnosis of the same bug. [`docs/naming-a-schema-failure.md`](docs/naming-a-schema-failure.md)
holds the rule in full.

- **Use the helpers in `@rally/contracts/zod-diagnostics`.** One
  implementation, deliberately: a boundary that writes its own drifts from the
  rest.
- **Never widen what is reported to the caller.** Issue codes and _declared_
  field names are schema shape and may cross. Record keys, unrecognized key
  names from an untrusted caller, rejected values, and an upstream's or MCP
  server's own message are data and may not.
- **A generic code is a defect, not a fallback.** `internal_error` on a path
  that had the reason in hand is a bug to fix in the change that finds it, the
  same standing as a flaky test.

## Capturing command output

For any command with non-trivial output (tests, typecheck, lint, migrations,
server startup), write the full output to a file rather than reading it
through a truncating pipe:

```bash
pnpm test 2>&1 | tee /tmp/test.log   # inline preview plus the full file
pnpm test &> /tmp/test.log           # silent; read or grep the file afterwards
```

`2>&1` must come before the pipe, or stderr bypasses `tee`. A pipeline reports
the last command's exit code, so keep `tee` last. Delete the logs when done.

## Verifying visible changes

**Every change a user can see must be looked at in a real browser before it
is called done.** Today that is the console (`apps/console`). Run the platform
on Node (`pnpm dev:platform`, see [`docs/dev-environment.md`](docs/dev-environment.md)),
drive it with Playwright, capture the screens you changed in light and dark,
and read the images. Use a globally installed Playwright; do not add a browser
driver to the repository.

## Documentation

**Before planning or making a change, read [`docs/README.md`](docs/README.md)** —
it indexes every document and says which one owns which area. Find the ones whose
scope matches what you are touching, read them first, and update them in the same
change. When a change introduces a subsystem no existing document covers, add
`docs/<lower-kebab-name>.md` and register it in that index — the index is the one
registry that has to stay complete. Product requirement documents are the exception: they
live in dated folders under `docs/PRDs/` and are not registered, per
[`docs/prds.md`](docs/prds.md). The root [`README.md`](README.md) links only to
that index and lists no documents of its own; do not add a second list there.

**A change to a Markdown file must be replicated to the documentation site in
the same change.** External developers read `apps/docs/content`, served at
`https://rallywith.ai/docs/`, not this repository's Markdown. After editing any
`.md` file, run `pnpm docs:mirrors`: it prints the site pages that carry the
files you changed. Update each page where the change affects what a developer
outside the company does or sees. [`docs/docs-site.md`](docs/docs-site.md) has
how the site is built.

**Every architecture or large module you create or substantially change gets its
own document in `docs/`, written to the shape in
[`docs/module-documents.md`](docs/module-documents.md)** — read it before writing
or editing one. It defines the threshold for what needs a document, the required
sections, and the one thing that is non-negotiable: each such document ends with
a **running changelog**, newest entry first, appended **in the same change as the
code**. An entry records what changed _and why it changed_ — the pressure that
forced it, the alternative that was rejected, and what a future change has to
respect. **Only add meaningful and material entries: one per pull request per
document, in the document that owns the mechanism, and none for a rename, a
test, a review round, or a documentation catch-up** —
[`docs/module-documents.md`](docs/module-documents.md#what-earns-an-entry) has
the full list and the test.

The code says what the module does and the diff says what moved; only
that section says why, and it is written for whoever changes this module a year
from now without you to ask. "Refactor" and "cleanup" are not a why. Never invent
one you do not know — say the earlier reasoning was not recorded.

## Pull requests

**Before opening a pull request, read
[`docs/pull-requests.md`](docs/pull-requests.md)** — it defines the required
description sections, the repository's merge style, and its rule that pull
requests are opened ready for review, never as drafts. Do not open a PR unless
you were asked to.

**Only rebase a branch in a PR if there is a conflict and not as a pre-merge ritual.**

## Security

Never commit secrets. `.env.local` and `.dev.vars*` are ignored and must stay
that way. Cloudflare administration credentials belong only to the local
deployment environment, never as Worker variables. MCP tokens are encrypted
above the store with `RALLY_CREDENTIAL_KEY` and never appear in a response or
an event; API keys and console tokens are stored only as hashes. The trust
model is in [`docs/rally-server.md`](docs/rally-server.md#security-and-trust-model)
and [`docs/hosted-platform.md`](docs/hosted-platform.md#security-and-trust-model).
