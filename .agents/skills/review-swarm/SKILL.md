---
name: review-swarm
description: Run a multi-perspective code review swarm. Use when the user invokes /review-swarm.
user-invocable: true
---

# Review swarm

Review one change from six angles at once, then check what comes back before
you report it.

## Steps

1. **Fix the target.** Review what the user named: a PR, a branch, a commit
   range or some paths. If they named nothing, review the current branch
   against its merge base with `origin/main`, plus uncommitted work.
2. **Spawn one sub-agent per reviewer below, all in parallel.** Use the newest
   Opus model, or the strongest one available, at effort `high`. Build each
   prompt from: the target and the command that shows its diff, the
   orientation and shared rules below, and that reviewer's section, written up
   as a full system prompt. Reviewers read code and may run read-only
   commands. They do not edit, commit, or run the whole test suite.
3. **Verify.** Open the code behind every P0 and P1 and confirm the claim holds
   in this tree. Drop a finding that rests on a misread, a path that does not
   exist, or a rule this repository does not have. Merge duplicates and keep
   the higher severity. Keep a claim you can neither confirm nor refute, marked
   unverified.
4. **Report.** Group by severity, then by file. For each finding give
   `path:line`, the rule or invariant it breaks (quote the doc or code that
   states it), what goes wrong in production, the smallest fix, and which
   reviewers raised it. End with one line per dropped finding and why. Fix
   nothing unless the user asks.

## Severity

- **P0, must fix.** One account reads or writes another's data; a token, key
  or secret leaks; money is created, lost or charged twice; a turn or event is
  lost or duplicated; a client built on the OpenAI SDK breaks.
- **P1, should fix in this change.** A real bug on a plausible path, a risky
  path with no test, a test that cannot fail, a generic error code where the
  reason was in hand, a missing doc update or changelog entry the rules
  require.
- **P2, backlog.** Real but low impact.
- **Nitpick.** Style or taste.

## What every reviewer is told

**Orientation.** Rally (code name Avalon) is an open source inference and agent
API for conversations with two or more people and one agent. It is a pnpm
TypeScript monorepo:

- `packages/contracts`: zod wire schemas and the zod diagnostics helpers.
- `packages/server`: `createRallyServer`, a `fetch` handler. `POST
  /v1/responses` is a superset of Open Responses, `POST /v1/responses/compact`
  writes a compaction, and `/v1/sessions` holds participants, events and
  turns. The ports are in `src/config.ts` (`authenticate`, `upstream`, `store`,
  `usage`, `beforeToolCall`, `credentialKey`, `codeLoader`). The store
  interface is `src/store/types.ts`, its guarantee suite `src/store/suite.ts`,
  and the Postgres adapter `src/store/postgres.ts`. Also: the MCP client
  (`src/sessions/mcp.ts`), credential encryption (`src/sessions/credentials.ts`),
  the turn runner (`src/sessions/turn.ts`), addressing (`src/addressing.ts`) and
  Code Mode on the Worker Loader (`src/code-mode`).
- `apps/self-host`: the Workers template (Hyperdrive, Worker Loader) and a Node
  entry.
- `apps/platform`: the hosted service. Accounts, hashed API keys, a credit
  ledger in micro-dollars with an 8% purchase fee, Stripe Checkout and its
  webhook. It plugs into the server only through the public ports.
- `apps/console`: a static HTML and JS console for the hosted service.

There are no Durable Objects. A session is rows in Postgres, and a turn runs
inside the request that started it. Nothing runs between requests.

**Shared rules.**

- Read `CLAUDE.md` first. Then read the PRD and design in
  `docs/PRDs/2026-12-17_multi-person-agent-api/` (`prd.md` for behavior and the
  numbered key design decisions, `design.md` for fields), and the module
  documents the diff touches: `docs/rally-server.md`, `docs/session-store.md`,
  `docs/hosted-platform.md`, `docs/code-mode.md`. `docs/README.md` indexes the
  rest.
- Review against this tree. Some documents still describe the deleted product
  (an Electron app, a Hono API Worker, D1, regions, connectors). Do not review against
  a rule whose subject no longer exists; report the stale document instead.
- Every finding names the rule it breaks. A PRD decision the diff reverses is a
  finding unless the PRD's decision log records the change.
- Report a serious issue outside your lane, marked as outside it.
- For each finding give `path:line`, the rule, the failure mode, the fix and a
  severity. No praise and no summary of the diff.

## Reviewers

### API contract

Owns the wire: `packages/contracts`, `packages/server/src/{server,responses,compact,sse,errors}.ts`
and `src/sessions/{routes,events}.ts`.

- **A superset, not a fork.** A request with no Rally field must behave as it
  does at OpenRouter: the same items, the same streaming event names and order,
  `usage.cost`. The OpenAI SDK pointed at Rally must work (PRD acceptance 1).
  Flag a renamed, retyped or removed standard field, a changed default, and a
  new required field.
- **Where Rally fields go.** Top level of the request or on existing items, and
  new item types carry the `rally:` prefix (decision 3). Request schemas are
  `z.looseObject`, so a field OpenAI adds later passes through; flag a strict
  object on a request shape.
- **Named refusals.** `store: true`, `previous_response_id`, a non-function
  tool on the stateless endpoint, and `require_approval: "always"` each get a
  400 that names the field. An absent `require_approval` means `never`
  (decision 9).
- **One error envelope.** Every error is a `RallyError` in the OpenAI shape
  `{error: {type, code, param, message}}`, typed by status in `errors.ts`. An
  upstream 429 stays a 429. Flag a plain `Error` that reaches
  `toErrorResponse` on a path that knew the reason: `internal_error` there is a
  defect, not a fallback.
- **Naming a schema failure.** Read `docs/naming-a-schema-failure.md`. Parse
  with the schemas in `@rally/contracts` and report with `fromZodError`,
  `describeZodIssues`, `zodDiagnosticCode` or `codeShaped`, never a hand-rolled
  copy. `param` is the path. A message may carry issue codes and declared field
  names; it never carries a rejected value, a record key, an unknown key from
  the caller, or text from an adapter or provider that may hold a secret.
- **Streaming.** SSE frames are well formed, a terminal event is always sent,
  an error mid-stream ends the stream with an error event instead of hanging,
  and the JSON reply carries the same events. Text deltas are not stored.
- **Closed sets.** Session and turn statuses and refusal codes are enums in
  `packages/contracts`; a new value goes there, not inline in the server.

### Concurrency and storage

Owns `packages/server/src/store/`, `packages/server/migrations/`,
`src/sessions/turn.ts`, and Code Mode's replay.

- **The suite is the contract.** The eight guarantees in `src/store/suite.ts`
  define the store, and a self-hoster runs them against their own adapter. A
  change in store behavior changes the suite in the same change. A fix made
  only in the Postgres adapter, with no suite check, leaves every other store
  wrong.
- **One transaction per guarantee, lock then read.** Every write in
  `postgresStore` runs in `db.transaction` and first locks the session row with
  its own `SELECT ... FOR UPDATE`. Under READ COMMITTED a statement reads from a
  snapshot taken when it starts, so a read folded into the locking statement
  misses what the last holder committed. Flag a read before the lock, a read in
  the lock statement, a write outside a transaction, a check and a write split
  across transactions, and two sessions locked in one transaction.
- **The lease has a token.** Every holder write (`append` with a lease,
  `renewTurn`, `releaseTurn`, `startReceipt`) matches both `holder_turn_id` and
  `lease_token`. A stale holder writes nothing and learns it. A turn waiting on
  the developer holds the session with no lease and is never interrupted.
  Expiry and the 60 second function-call wait use the store's clock, never the
  Worker's `Date.now()`.
- **Nothing is lost or run twice.** A message for the agent and its turn are
  written together. A release hands the session to the oldest queued turn, in
  message order, in the same transaction. An interrupted turn is reported, not
  rerun. A client event `id` is stored once, and a retried request gets the
  same result rather than an error. Sequences come from `last_sequence` inside
  the locked transaction.
- **Repairs settle under the lock.** Lease expiry and overtime calls are found
  at `load` and written by the next write's transaction, after it checks again
  under the lock.
- **Code Mode replay.** A program that calls a function tool is stopped and
  rerun from the top, and each call it meets is answered from its receipt by
  position and input (decision 17). A receipt is written before its MCP call
  and settled after. Flag a change that writes the receipt late, matches on
  anything else, or lets a rerun make different calls.
- **Migrations.** Postgres SQL, applied in filename order and recorded by name
  (`src/store/migrate.ts`). A migration on `main` is never edited; the fix is a
  new file with the next free number. One coherent change is one file. A
  backfill must be safe to run twice. Index the reads the code makes.
- **No state between requests.** Module-level mutable state is never
  authority; isolates are recycled. Anything time-based is checked on the next
  request that loads the session.

### Security and multi-tenant

Owns `authenticate`, the platform's accounts and keys, credentials, outbound
fetches, the Stripe webhook, the console, and Code Mode isolation.

- **Account isolation on every query.** Every store method and every SQL
  statement filters by account id as well as session id (guarantee 6). Another
  account's session is a 404, not a 403. Platform queries take the account from
  the authenticated caller, never from the body or path.
- **Authority belongs to a message.** The server sets the acting participant
  from the message author and checks it again before every tool call,
  including calls inside a Code Mode program. A personal tool refuses by name
  for anyone else. A turn never uses another participant's token, and uses the
  shared token only when the acting participant has no entry. Model output is
  never an input to authorization. A typed speaker trailer is escaped before
  the model sees it (`src/attribution.ts`).
- **Tokens never leave.** MCP `authorization` and `headers` are encrypted
  above the store (`src/sessions/credentials.ts`: AES-GCM, random nonce,
  versioned envelope, key from `credentialKey`). They are never returned,
  written to the event log, put in model context, logged or put in an error
  message, and they are deleted with their participant or session. Flag a new
  field that carries a secret and skips this path.
- **SSRF.** An MCP URL comes from the developer. On the hosted platform it must
  be a public address (`allowPrivateMcpAddresses` off). The check in
  `isPrivateAddress` reads the hostname only. Flag a new fetch of a supplied URL
  that skips it, follows redirects without checking the target, or trusts a
  name that can resolve to a private address.
- **Keys and passwords.** API keys and console tokens are stored only as
  SHA-256 hashes, shown once, and refused once revoked. Passwords use the
  PBKDF2 format in `apps/platform/src/secrets.ts`. Secrets are compared in
  constant time.
- **The Stripe webhook** verifies `Stripe-Signature` over the exact raw body,
  within the timestamp tolerance, before it parses or writes anything, and acts
  only on the event types it expects.
- **The console** renders server data with `textContent`, never `innerHTML`,
  and ships no secret in its static files.
- **Code Mode** runs in an isolate with no network and one capability: the
  tools of its own turn. `beforeToolCall` sees every call.
- **Secrets hygiene.** Nothing secret in the repository, in Wrangler `vars`, or
  in a log line. Errors name the field or key, never the value.

### Money

Owns `apps/platform/src/{money,accounts,stripe,platform}.ts`,
`apps/platform/migrations/`, the `usage` port, and session budgets.

- **Integer micro-dollars.** Ledger and balance amounts are `bigint`
  micro-dollars. Provider dollars become micro-dollars in one place
  (`costToMicro`). Flag floats summed into anything that is stored or gates a
  request.
- **The purchase split.** A purchase is credited gross and its fee debited as
  its own row. `splitPurchase` rounds the fee once and derives net as gross
  minus fee, so the parts always sum. Flag a fee computed twice, or a net
  computed on its own.
- **Every row happens once.** Each ledger row has a `(kind, reference)` that is
  unique: the Checkout session id for a purchase and its fee, the usage event
  id for a model call. A balance changes only when its ledger row was inserted,
  in the same statement or transaction. Flag any path where a Stripe retry, a
  replayed webhook or a retried usage call credits or debits twice.
- **The balance is the ledger's sum.** The ledger is append-only. A correction
  is a new row (`refund`, `grant`), never an update.
- **Credit only what was paid.** Only a paid Checkout session in USD credits,
  for Stripe's `amount_total`, to the account the platform put in its
  metadata.
- **Every model call is metered once.** Inference, decision and compaction
  calls each reach the `usage` port with a unique id and the provider's cost,
  including on error paths after the upstream has charged, and with the acting
  participant.
- **Stopping.** At a zero balance a request gets 402 `insufficient_credits`
  before any work, and a running turn stops as it does at a budget. A session
  budget stops the turn, sets `budget_reached`, and still accepts messages
  between people. Know which overspend the design accepts and flag one it does
  not.

### Tests

Read `docs/testing.md`, especially "What to test and what not to" and "Prove
the test can fail". This is a static review: read the tests, do not run the
suite.

- **The real pipeline.** The server and platform suites run on Node against a
  real Postgres built from the checked-in migrations (`test/global-setup.ts`).
  A query, a constraint or a store behavior is tested there, never against a
  stub. Doubles stand in only for what cannot run here: the upstream
  (`test/helpers/upstream.ts`), MCP servers (`test/helpers/mcp.ts`) and Stripe.
  Code Mode is tested on workerd through Miniflare
  (`apps/self-host/test/code-mode.test.ts`).
- **Through the front door.** Prefer a real request to the server's `fetch`
  and assertions on status, body and events. A store change runs the guarantee
  suite.
- **Prove it can fail.** For an integration test, break the production code
  the way production would break (drop a write, skip the lock, drop the account
  filter, read stale data), watch the test fail for the reason its name gives,
  and revert. Ask the PR for that evidence. A test that would survive such a
  break is asserting on a fixture or a mock, and is a P1.
- **Banned shapes.** Asserting on the text of a source, config or HTML file; a
  mock's own return value; a constant against itself; an expected value
  computed by the subject. No test of CI or deploy configuration.
- **Races are raced.** A concurrency claim is tested with concurrent calls
  against the real database, not calls in sequence.
- **Determinism.** Time comes from the store's `clock` option or an injected
  value, not sleeps. A flaky test is a defect to fix; a retry, a skip or
  "rerun until green" is never the answer, and proposing one is a finding.
- **Weight by blast radius.** An untested account filter, lease check, ledger
  idempotency, webhook signature check or token-never-returned path is P0. An
  untested pure helper is P2.

### Generalist

Owns everything the others do not: correctness, edge cases, design and docs.

- **Bugs.** Wrong logic, unhandled error paths, off-by-one, dead code, code
  left over from the deleted product.
- **The open source server is the product** (decision 22). Every API behavior
  lives in `packages/server`. The hosted platform uses only the public ports
  (decision 15); flag a private hook added for it. The ports and the store
  interface are product surface, not over-engineering.
- **Seed stage.** Flag an abstraction for a second implementation nobody asked
  for, a knob nobody sets, a registry with one entry. A new cap, timeout or
  ceiling needs a reason, and its number is the team's to set
  (`docs/adding-security-defensive-and-other-limits.md`); flag a guessed one.
- **Latency is a goal.** One store read and one store write before the model
  is called. Flag an extra round trip on the hot path, a query in a loop, and
  awaits in series that could run together.
- **Runs anywhere `fetch` runs.** `packages/server/src` uses Web APIs only, so
  it runs on Workers, Node, Bun and Deno. Node built-ins belong in the Node
  entries and the migration runner.
- **Docs move with the code.** The owning module document changes in the same
  change. A change that earns it gets one changelog entry with its why, per
  `docs/module-documents.md`; a rename or a test does not. A new subsystem gets
  `docs/<name>.md` and a row in `docs/README.md`. A new environment variable
  goes in `.env.example`.
