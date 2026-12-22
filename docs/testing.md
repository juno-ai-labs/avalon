# Writing a test

Which suite a new test belongs in, what it runs on, and the check it has to pass
before it is worth keeping. Read it before adding tests to a change.

Two rules run through everything below. **Default to the real pipeline**: the
real server over a real Postgres with the checked-in migrations, and real workerd
for what the Workers runtime decides. A double stands in only for something that
*cannot* run here, never for setup that was inconvenient. And **prove the test
can fail**: an integration test that stays green while the behavior under it is
broken does not cover that behavior, and its name says it does. One boundary sits
beside them: [do not test CI or deployment
configuration](#do-not-test-ci-or-deployment-configuration). Under all of it is
the rule in [What to test and what not to](#what-to-test-and-what-not-to): a test
runs the subject and asserts on what it produced, never on the text of a source
file.

[`type-safety-boundaries.md`](type-safety-boundaries.md) owns how a test double
is *typed*; this document owns whether it should exist at all.
[The flaky-test rule](../AGENTS.md#flaky-tests) owns what to do when a test fails
once and passes on a rerun.

## The suites

| Suite | Command | Runs on |
| --- | --- | --- |
| `packages/server/test/**/*.test.ts` | `pnpm --filter @rally/server test` | Node. `createRallyServer` served by `serveNode` on a random port, over the Postgres store and a migrated test database. Requests go over real HTTP. `store-suite.test.ts` runs the [store guarantees](#the-store-guarantees) against the Postgres store. The Code Mode files run programs through [the loader stand-in](#the-worker-loader-on-node). |
| `apps/self-host/test/**/*.test.ts` | `pnpm --filter @rally/self-host test` | **Real workerd** through Miniflare 4. Builds the template with `wrangler deploy --dry-run` and runs that bundle with a real Worker Loader, against the test Postgres. This is the only suite that runs a program in an isolate. |
| `apps/platform/test/**/*.test.ts` | `pnpm --filter @rally/platform test` | Node. The hosted platform (accounts, API keys, the credit ledger, Checkout and its webhook) over a database with both the store's and the platform's migrations. |
| `packages/contracts/src/**/*.test.ts` | `pnpm --filter @rally/contracts test` | Node. Pure schema and diagnostic logic. |
| `sdks/typescript/test/**/*.test.ts` | `pnpm --filter @rally/sdk test` | Node. A `unit` project, and an `e2e` project whose global setup starts `pnpm --filter @rally/server sdk-test-server`: the real server over a fresh Postgres database, with a scripted model and an echo MCP server. [`sdks.md`](sdks.md#testing) has the script and the behaviors every SDK proves. |
| `sdks/go`, `sdks/python`, `sdks/rust`, `sdks/ruby` | Each language's own runner (`go test ./...`, `uv run pytest`, `cargo test`, `bundle exec rake test`), from the SDK's directory | That language's toolchain, outside the pnpm workspace. Unit tests, and end-to-end tests against the same `sdk-test-server`. `pnpm test` does not run them; each has its own CI lane. |
| `examples/*/test/**/*.test.ts` | `pnpm --filter @rally/example-<name> test` (`cli-chat`, `openai-migration`, `web-chat`) | Node. Each file starts `sdk-test-server` and drives the example against it: the terminal programs as child processes, the web chat's route handlers in process. |
| `apps/docs/test/**/*.test.ts`, then `apps/docs/scripts/run-samples.mjs` | `pnpm --filter @rally/docs test` | Node. The first builds the documentation site and breaks it on purpose. The second runs the site's `curl` and TypeScript samples against `sdk-test-server`; each SDK's CI lane runs its own language. [`docs-site.md`](docs-site.md#testing) has both. |
| `scripts/*.test.mjs` | `pnpm test:scripts` | `node --test`. The repository's own tooling. |

### The live acceptance script

`packages/server/scripts/live-acceptance.ts` (`pnpm --filter @rally/server
live`) is not a test. It runs the PRD's model-dependent acceptance (2, 3 and
16) and the model-usability checks against a running server and real
OpenRouter models, so it spends money and its answers vary from run to run.
Run it after changing any text the model reads: the room instructions, a tool
note, a refusal sentence, the compaction prompt. The testing models are
`deepseek/deepseek-v4.1-flash-1214` (the default), `openai/gpt-6.1-terra` and
`google/gemini-4-neon`, pinned to dated versions so a run does not drift when
an alias moves. Run it on each (`CONVERSATION_MODEL`), more than once, and
record the result in the PRD's `acceptance.md`.
[`writing-prompts.md`](writing-prompts.md) has the wording it has already caught.

Its shared-MCP check starts an echo MCP server on this machine, which a
deployed Rally cannot reach. Against a deployment, set `LIVE_MCP_URL` to a
public echo server: `packages/server/scripts/live-mcp-worker.ts` is one,
deployed as its own Worker (its header has the command). A Rally Worker cannot reach a Worker on
its own account's `workers.dev`, so give that one a custom domain on another
zone or another account. Flow 8 waits for the abandoned turn to store what
its model wrote, then for its lease to lapse, so a slow model's long call
does not end the wait early.

`pnpm test` runs every workspace package's `test` script at once, the
TypeScript SDK and the examples included. CI runs `pnpm test &&
pnpm test:scripts` in one lane, and each SDK outside the workspace in a lane of
its own, all with a `postgres:17` service and `DATABASE_URL` pointing at it.

### The test database

Each package's Vitest global setup calls `createTestDatabase` in
`packages/server/test/global-setup.ts`. It connects to `DATABASE_URL` when that
is set (CI's service container), and otherwise starts the local cluster from
`scripts/local-postgres.mjs` (port 54329). It then drops and recreates a
database named after the package (`rally_test_server`, `rally_test_self_host`,
`rally_test_platform`) and applies the checked-in migrations, so every run
starts from the schema the migrations write and nothing else. The platform's
setup applies the store's migrations and then its own.

Two traps follow from that:

- **The name is per package, not per checkout.** Two sessions that run the same
  package's tests against one Postgres server drop each other's database
  mid-run. Give the second session its own cluster (`RALLY_PG_PORT` and
  `RALLY_PG_DIR`, then point `DATABASE_URL` at it) rather than sharing.
- **Tests in a package share one database.** The server and self-host configs
  set `fileParallelism: false`. Each test makes its own account and session
  with fresh ids, so tests do not need to clean up rows, but a test must not
  assume a table is empty. The platform's files do run in parallel, so its
  `signUp` helper (`apps/platform/test/helpers.ts`) gives every account an
  email no other test uses.

## Where a new test goes

Pick the highest rung the behavior can actually run on. Dropping a rung is
allowed; doing it silently is not. Say in a comment what could not be run.

### 1. The real server over real Postgres

The default for anything a route, the turn loop, the store, or a migration
decides. `test/helpers/rally.ts` gives you the pieces:

- `startRally({ upstream })` builds `createRallyServer` with static API keys, a
  `FakeUpstream`, and the Postgres store, and serves it on Node. Its `json` and
  `request` helpers send authenticated HTTP.
- `testStore()` opens the Postgres store on the test database, for a test that
  reads rows back or passes its own store to `startRally`.

Assert on what a client would see (status, body, the events a stream sent) and
on rows read back through the store, not on what the test wrote. A wrong column,
a broken query, or a constraint the migration declares fails here.

### 2. Real workerd

Anything whose truth depends on the Workers runtime: Code Mode and the Worker
Loader, the bundle wrangler builds, `nodejs_compat` behavior, or the `pg` driver
inside workerd. `apps/self-host/test/code-mode.test.ts` is the pattern: build
the bundle as a deploy would, start Miniflare with the bindings the template
reads, and send requests with `dispatchFetch`.

Two things it does not cover. It passes `DATABASE_URL` as a plain binding, so
Hyperdrive itself is not exercised. And the bundle build costs time, so it
happens once in `beforeAll` and the config widens the test and hook timeouts.
Add a case to that file, or a new file beside it, rather than a second Miniflare
setup somewhere else.

### 3. Doubles for what cannot run here

Three external services cannot run in a test, and each has one double:

| Real service | Double | Where |
| --- | --- | --- |
| OpenRouter (Responses and Decisions) | `FakeUpstream` | `packages/server/test/helpers/upstream.ts` |
| A third-party MCP server | `EchoMcpServer` | `packages/server/test/helpers/mcp.ts` |
| Stripe Checkout | `FakeStripe` | `apps/platform/test/helpers.ts` |

Each is a real HTTP server on a random local port, so Rally's own client code
(fetch, SSE parsing, the MCP transport, request signing) runs unchanged. Each
records what it was sent, so a test can assert on *what Rally asked for*, which
is often the more useful half. Script `FakeUpstream` with `queue(...)` for model
steps and `decide` for the decision model.

Double that collaborator and nothing else. Postgres, the store and the server
are never doubled. A new external service gets one double of the same shape, a
local HTTP server, rather than a module mock.

#### The Worker Loader on Node

The Workers runtime has one stand-in, and it is narrow.
`packages/server/test/helpers/code-loader.ts` takes the place of Cloudflare's
Worker Loader so the server suite can run Code Mode's turn side (the gateway,
`beforeToolCall`, refusals, reruns and replay) on Node. It evaluates the two
modules the runner hands the loader, the real `ENTRY_SOURCE` and the wrapped
program, in the test process. Only their imports and the entry's
`export default` are rewritten, and it throws if those lines move, so the
entry's own contract is the code under test. What it cannot give is the
isolate: no network block, no RPC cloning, no workerd. Anything that depends on
those, or on the bundle wrangler builds, is tested in
`apps/self-host/test/code-mode.test.ts` on real workerd. A Code Mode behavior
that the template's configuration can reach belongs there as well, even when a
Node test covers it; one that needs a config port the template does not set,
such as `beforeToolCall`, stays on Node and says so.
[`code-mode.md`](code-mode.md#testing) lists which file covers what.

**A clock is also a collaborator, and no real wall-clock timer decides a
test's outcome.** A deadline a helper sets is set far above any legitimate run;
a small one appears only in a test whose subject *is* the deadline, and says so
at that call site. Where the interleaving is the point, stage it causally: hold
the collaborator on a promise the test resolves, assert the intermediate state,
then release. Do not size a sleep to win the race. `FakeUpstream`'s `delayMs`
holds a model step open for a test about what happens during a turn; it is not a
way to order two events.

### 4. `vi.mock` on a module

The last resort. Mocking a module replaces code the change is supposed to
protect, and the mock keeps passing after the real module's contract moves. If
the subject's dependencies are all mocked, the test covers the wiring of the
mocks. No test in the tree uses it today.

## The store guarantees

`packages/server/src/store/suite.ts` exports `storeGuarantees(makeStore)`: the
guarantees every `SessionStore` must keep (increasing sequences, lease fencing,
one copy of a repeated client event id, one turn per session, account scoping,
and the rest), each as a named check that throws on failure.
It is framework-free and exported as `@rally/server/store-suite` so a
self-hoster can run it against a store of their own.

**Any store adapter must pass it.** `test/store-suite.test.ts` runs it against
the Postgres store:

```ts
for (const guarantee of storeGuarantees((clock) => (clock ? myStore({ clock }) : store))) it(guarantee.name, guarantee.check);
```

A new adapter adds the same three lines with its own store. The suite passes a
`clock` when a check needs to move time; build a store on that clock. A new guarantee goes
into `suite.ts`, not into a Postgres-only test, so every adapter is held to it.
Each check makes its own account and session, so the checks can share one
database.

## Do not test CI or deployment configuration

**Never write a test whose subject is CI or deployment.** That covers a test that
reads a `.github/workflows` file, a `wrangler.jsonc`, or a deploy config, and a
test of a script whose only job is to provision, pick a deploy mode, or check
health around a deploy. Such a test restates the configuration in a second
place, so it fails exactly when somebody changes the configuration on purpose. It
also proves nothing the run does not: a workflow that is wrong fails when it
runs, and a deploy that is wrong fails the deploy. That is the monitoring this
team relies on ([`AGENTS.md`](../AGENTS.md#where-we-are)).

What stays tested is code that decides something about data, however it is
invoked: the migration runner (`migratePostgres`) is code, and its effect is
proved by every suite that runs against a migrated database. Test such logic
through its own functions, never by asserting where a workflow calls it.

## Timeouts and waiting

**A poll's budget sits well below the enclosing test's.** That is the reason to
write a poll: it fails with an assertion and a line number, where a harness
timeout names nothing. Waits that chain in one test share one deadline.

**A per-test or per-hook timeout may only widen the config's default, never
narrow it, and it carries a comment naming the wait it is for.**

**Never install fake timers mid-test, after setup has armed real ones.** Vitest
does not move timers that are already pending, so they keep running on the real
clock while the test advances a fake one.

**Close what a test opens in a hook, not at the end of the body.** A server, a
double, or a database client started for a test is stopped in `afterEach` or
`afterAll` (`sessions.test.ts` collects them in a `running` list). A failing
assertion throws past any cleanup at the end of a body, and the leak is then
blamed on the next test.

## How much to run

**Match the run to the size of the change.** CI runs every suite for each
revision of an open pull request, so a local run buys confidence rather than
correctness. Two things qualify that: `ci.yml` runs on pull requests (and when
the platform deploy calls it on `main`), so a branch with no pull request runs
nothing; and `pnpm docs:check` is in no CI
lane, so run it yourself after editing `docs/`.

Run the suite that covers what you touched. Run the full `pnpm test` when the
change reaches further than you can list: `packages/contracts`, the store and
its migrations, `createRallyServer`'s config, or the test helpers. It also runs
once more after fixing a flaky test, per
[the flaky-test rule](../AGENTS.md#flaky-tests).

One file at a time, with the path relative to the package:

```bash
pnpm --filter @rally/server exec vitest run test/sessions.test.ts &> /tmp/test.log
```

A narrow run you actually read beats a wide one you skim. If a test outside what
you touched fails, that is a real result and it belongs to this change.

## What to test and what not to

**This applies to every test.** A test runs the subject and asserts its
observable output against a literal: the status and body a route returned, the
rows read back, the events a stream delivered, the string a function returned
for a fixed input. Its name says what behavior it covers, and it fails when that
behavior breaks.

**A test never reads a production source, config, or HTML file and asserts on
its text.** `readFileSync` of a `src/` module, a `wrangler.jsonc`, or
`apps/console/public/index.html` followed by `toContain` cannot fail for the
reason its name claims, only because the string moved, and the fix every time is
to paste the new spelling in. The same goes for a test that walks a directory to
check which files import a module. If a rule is worth pinning, something has to
*run* it, or lint has to enforce it.

| You want to enforce | Do this |
| --- | --- |
| Only some files may import a module | `no-restricted-imports` in `eslint.config.mjs`, with `files` and `ignores` naming who may. |
| A code-shape rule | A custom ESLint rule (none exists yet), registered in `eslint.config.mjs`. It sees the AST, so it fails on the shape rather than a spelling, and it runs on the file added next month. |
| A config or deploy setting | Not to be tested; the deploy is the test. See [Do not test CI or deployment configuration](#do-not-test-ci-or-deployment-configuration). |
| A constant must match across packages | Import it from the package that owns it, or derive the second from the first. Never scan a source file for the spelling. |
| A mock or double was called | Assert the state the call produced, or the arguments the double recorded. `toHaveBeenCalled()` alone asserts that Vitest works. |
| A constant has its value | Nothing. `expect(LIMIT).toBe(50)` is the constant written twice. Test what the code does with it. |

**A good test:**

- fails when the behavior it is named after breaks, and for that reason;
- asserts a literal the test wrote, not a value the subject or a double produced;
- survives a refactor that keeps the behavior.

**None of this lowers the bar.** Every behavior change needs a test that can fail
for the reason it names, and one without is a review finding. The one exception
is a change no test can run, such as a deploy setting or console styling. There
the author verifies another way and says so in the pull request's
**Validation** section. "No test, checked by hand in a browser" is an honest
answer; a source scan named as if it were coverage is not.

## Prove the test can fail

**This applies to integration tests**: anything that runs against the real
server, the real store and migrations, or workerd. In this tree that is every
test under `packages/server/test`, `apps/self-host/test`, and
`apps/platform/test`. Pure logic, such as the `packages/contracts` tests, is
exempt from the cycle because nothing real is underneath it to break: the only
break available is flipping the literal the assertion mirrors, which proves
nothing. For those, read the list of assertions that survive a break, below,
instead.

The exemption is from the cycle only. A unit test still runs its subject and
asserts a literal, and a test that reads a source file is out at every level.

**Break the behavior the test names, watch that test fail, then revert.** Make
one edit in the production code. Never edit the test. Run only the file you are
proving, capturing the output to a file
([capturing command output](../AGENTS.md#capturing-command-output)), since the
failure you are there to read is the part a pipe cuts off. Under `--filter …
exec` the path is package-relative; the repo-relative path a failure prints
fails as `No test files found`. Check it failed for the reason the test is named
after, then revert.

**Break it the way production would break.** Drop the write, skip the lease
check, store a repeated client event id twice, send the turn to the wrong
participant, serve the stale row. What you want to learn is whether the test
notices a defect a user could feel. If the only break you can find is flipping
the literal the assertion mirrors, the test is pinned to a literal, and the fix
is a better assertion: read the row back, read the events the stream sent.

**Prove each behavior once, not each `it()`.** If one break turns several tests
red, that run proves all of them.

**Keep the run narrow.** It costs two runs of that one file: one with the break,
one after the revert. Confirm the revert by reading the diff for the mutation,
since `git diff` also holds the rest of your change. Never widen the
confirmation to the package or `pnpm test`.

A failure that names something else (a fixture that threw, a schema parse, a
timeout) proves the test runs, not that it observes the behavior. An assertion
that survives the break is asserting on something other than the subject, and
it is usually one of these:

- **The double's own configuration.** Queuing `{ text: "ok" }` on
  `FakeUpstream` and asserting the reply says `ok` proves the double works,
  unless the test is about how Rally carries that text through.
- **The expectation computed by the subject.** Calling the function under test,
  or a helper it calls, to build the expected value lets any consistent wrong
  answer pass. Write the literal.
- **Types restated as assertions.** `toBeDefined()`, `toBeTruthy()`, or
  `typeof x === "string"` on a value whose type already says so.
  `pnpm typecheck` covers it.
- **The seed, not the result.** Asserting on a row the test inserted without the
  operation under test having read, moved, or rewritten it.
- **`toHaveBeenCalled()` as the whole assertion**, when what matters is the
  state the call produced. Assert the row, the response body, or the event.
- **A round trip through one module.** Parse then serialize with no fixed
  literal on either end passes for any self-consistent format, a broken one
  included.
- **A snapshot of a stub**, which pins the fixture and is re-baselined the
  moment it is wrong.
- **The test's own elapsed time.** A bound built from a `Date.now()` the test
  took before its own setup is asserting on the machine. Compare two timestamps
  the subject wrote instead.
- **The source text.** Reading a module off disk and asserting a string is in
  it. Ruled out at every level; see
  [What to test and what not to](#what-to-test-and-what-not-to).

What to assert instead: the observable output of the real thing. The status and
body a route returned, rows read back through the store production uses, the
events a stream sent, the request a double recorded, the error a rejected input
produced.

## Fixtures

Fixtures are scanned like source. A key or token fixture must not look like the
real thing: an `eyJ`-prefixed literal trips the Gitleaks `jwt` rule and fails the
`secrets` gate on the pull request that adds it. The scan reads commits, so
deleting the fixture in a later commit does not clear it; the branch's history
has to be rewritten. The test keys in `test/helpers/rally.ts` (`rk_test_key`, a
counting-bytes `CREDENTIAL_KEY`) are the shape to copy.

**Global and timer state is set and restored in hooks, never in a test body.**
`vi.useFakeTimers()` pairs with `vi.useRealTimers()` in an `afterEach`;
`vi.stubGlobal` and `vi.stubEnv` pair with their unstub calls. A restore that a
throwing assertion can skip is not a restore, and the test it leaks into is the
one that gets blamed.

## Recording what you covered

Every module document carries a **Testing** section listing the suites that
cover it, the command for each, and the traps
([`module-documents.md`](module-documents.md#the-sections-of-a-module-document)).
Update it in the same change: a suite nobody knows about is a suite the next
person duplicates. The pull request's **Validation** section names what was
actually run; see [`pull-requests.md`](pull-requests.md).
