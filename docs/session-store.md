# The session store

A session is rows in a database. The store is the one interface the server
uses to read and write them, so a self-hoster can bring their own database by
writing an adapter that passes the guarantee suite. Rally ships one adapter,
for Postgres.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/server/src/store/types.ts` | `SessionStore` and its records. The public contract: a change is a major version. |
| `packages/server/src/store/suite.ts` | `storeGuarantees(makeStore)`: the thirteen guarantees as runnable checks. Exported as `@rally/server/store-suite`. |
| `packages/server/src/store/postgres.ts` | `postgresStore` and `openPostgres`, the connection helper the hosted platform shares. |
| `packages/server/migrations/` | The schema. The authority for every table below. |
| `packages/server/src/store/migrate.ts`, `scripts/migrate.ts` | `migratePostgres`: applies migrations under an advisory lock. |
| `scripts/local-postgres.mjs` | A local Postgres for development and tests (`pnpm db:start`). |

## How it works

Every method takes the account id and the session id. Each write that
decides from what is stored (`append`, `releaseTurn`, `update`, the
participant writes) is one transaction that begins by locking the session's
row, so writes to one session are serial and writes to different sessions
never wait on each other. `putToolList` and `settleReceipt` are single
statements that need no read first. `renewTurn` is two statements on one
connection: the update, which waits for any write that holds the row, then
the read of the cancel flag and the events after the turn's last read. In
one statement the read would see the snapshot taken before the write it
waited on, and miss that write's cancel or steer. It needs no transaction:
the update has committed, and the read only has to start after it.

**A receipt starts under a shared lock.** `startReceipt` takes the session's
row `FOR SHARE`, checks the lease on it, then inserts. `FOR SHARE` waits for a
write that holds the row, such as an interrupt marking the turn's receipts
`unknown`, and then sees the lease that write left; a single
`INSERT ... SELECT` read the lease from its snapshot and could start a receipt
the interrupt never marked. It is not `FOR UPDATE` because a program's calls
made together start receipts at once and need not wait on one another.

**The lock is its own statement.** Under READ COMMITTED a statement reads
from a snapshot taken when it starts, including its subqueries. A statement
that locks the row and reads the queue in one go reads the queue as it was
before the lock was granted, and misses what the previous holder committed.
The adapter runs `SELECT 1 ... FOR UPDATE`, then reads.

**Time comes from one clock per transaction.** Times are milliseconds since
the epoch in `bigint` columns. Every statement uses
`coalesce($1, clock_timestamp())`, so a test can pass its own clock and the
lease and the 60-second function wait can be tested without sleeping.

**The turn lease.** The running turn holds the session with a random token
and an expiry. `renewTurn` extends it; `releaseTurn` either frees the session
or hands it to the next queued turn in the same transaction and returns the
new lease. A turn waiting on a function result holds the session with no
lease, so it is neither interrupted nor able to block forever: the request
that answers the last call resumes it.

**One rule hands a free session over.** Any write that leaves the session
with no holder gives it to the oldest queued turn in the same transaction,
unless the session is at its budget: `append` with `schedule`, `releaseTurn`,
`update` (a raised budget) and `removeParticipant` (a cancelled waiting turn).
At its budget means marked `budget_reached`, or usage, with the cost the
write adds, at or past the limit; the store checks this itself, so a caller
that forgets a flag cannot start a turn past the budget, and a turn whose
view of the limit is older than an update cannot mark the session at a
budget it no longer has. Usage and the limit are integer micro-dollars
(`costToMicro`), so the comparison is exact. `append` returns the session's
usage and limit as it wrote them (`usageTotalMicro`, `budgetLimitMicro`),
which a running turn checks against, so a budget changed mid-turn reaches
the turn at its next append with no extra read. A write that leaves
the session free also sets its status by the same rule, whatever spent the
budget (a decision, a cost added without a lease, an interrupt), and emits
`session.budget_reached` when it changes. A turn left queued reports in
`behind` the holder, else the turn ahead of it in the queue, else null.
The write returns the lease, and the request that made it runs the turn.
`releaseTurn` with `holdQueue` leaves the queue instead; a
turn stopped because the account ran out of credit passes `holdQueue`, so the
queue does not run more model calls past zero. The next write that schedules,
such as the next message after a top-up, starts the oldest.

**A steer is decided under the lock.** An entry that asks to steer carries
two forms: the steer, and the message queued as its own turn with a
`session.message.requeued` event. The store keeps the steer only if the
holder is running a turn for its author when the write runs; the caller's
load may be out of date. A turn that ends passes `readThrough`, the sequence
through which it gave its author's steers to the model, and `releaseTurn`
queues one turn for any steer stored after it, with a
`session.message.requeued` event for each. A steer is found by its item's
`delivery: "steer"`. Two releases are exempt: a turn released to wait on the
developer, which reads the whole transcript when it resumes, and a cancelled
turn, because a cancel or its author leaving stops what they asked for, the
steer included. A turn whose cancel was recorded while it ran is settled
`cancelled` at release instead of waiting. An interrupt repair queues a turn
the same way for its author's steers stored after the turn's last event: a
steer can join a turn whose request is already gone, while its lease is live.

**A cancelled waiting turn answers its calls.** Cancelling a waiting turn,
its author leaving, and a release that settles a turn `cancelled` instead of
waiting all store a `function_call_output` with `TURN_CANCELLED_OUTPUT` for
each unanswered call, in the same transaction, and mark the call `cancelled`.
Every top-level `function_call` is sent to the model on every later turn, and
an upstream refuses a call with no output.

**A call is keyed by an id Rally minted.** A pending call's key is its
`function_call` item's id, and a direct MCP call's receipt key is its
`mcp_call` item's id; a program's calls are named from its `rally:code_call`
id. An upstream that numbers call ids per response reuses one within a turn,
and keying by it made the second call collide with the first. `callId` stays
the upstream's: the developer answers by it, and a result is matched to the
waiting call with that id.

**`load` reads from the last compaction.** A session's compaction is a
`session.compaction` event (`CompactionEvent`) that a turn appends under its
lease: the `compaction` item with the summary, and `from_sequence`, the first
sequence the summary does not cover. `load` returns the latest one's item
first and then every `session.item.done` from `from_sequence` on, in sequence
order, so the kept tail, which is older than the event, and anything stored
while the summary was written both survive. Earlier items and earlier
compactions are not read. The event is the server's own record: `listEvents`
and `renewTurn` skip it, and only its sequence is visible, as a gap. When a
session compacts is the server's; see
[rally-server.md](rally-server.md#how-a-session-compacts).

**Client event ids have their own table.** Every accepted entry's client id is
stored in `rally_client_events`, whether or not the entry stored an event.
`load` takes the request's client ids and returns which are stored, in its
one round trip, so a retry skips the decision its first attempt paid for. A
respond or a cancel stores none, and its retry must still be a duplicate: a
retried respond would start a second turn, and a retried cancel would cancel
the next one. A cancel without a turn id names whichever turn holds the
session when the write runs, resolved under the lock.

**Connections.** `pool` keeps connections open (Node, Bun, Deno). `client`
opens one connection per call, which is what Hyperdrive expects on Workers,
where a connection cannot outlive its request. The mode is detected from
`navigator.userAgent`.

## Invariants

The thirteen guarantees, each a check in `suite.ts`:

1. Sequences in a session are unique and increase.
2. A stale lease writes, renews, releases and starts receipts for nothing.
3. A client-supplied event id is stored once, under concurrency, including
   for an entry that stores no event (a respond, a cancel).
4. Release against a concurrent queue never loses a turn, and queued turns run
   in order. A held queue waits for the next scheduling write; a participant
   leaving or a raised budget starts the next queued turn in the same write.
   A write that brings usage to the limit hands over nothing; usage is summed
   exactly in micro-dollars, and a limit raised while a turn ran leaves its
   release free to hand over.
5. At most one turn holds a session, under ten concurrent appends.
6. No method reads or writes another account's session, each one checked
   against state the owner really has.
7. A waiting turn holds without a lease, is not interrupted, and resumes when
   its last call is answered.
8. A message and the turn it starts are stored in one transaction.
9. An interrupted turn's started receipts are reported `unknown`, and its
   lease starts no more. This check passes `makeStore` a clock and fails if
   the store ignores it.
10. A steer joins only its author's running turn, decided under the lock;
    otherwise it is queued. A steer stored after the turn's last read is
    queued at release.
11. A repair is checked again under the lock: a lease renewed after the
    caller's load is not interrupted, and a call answered after it gets no
    second output.
12. A turn cancelled while it waits, or at the release that would have it
    wait, answers every call it handed out, and holds the session no more.
13. After a `session.compaction`, `load` returns its summary item first, then
    every transcript item from its `from_sequence` on, and nothing older; a
    later compaction replaces it; the event list never shows one.

Breaking any of them breaks a user-visible rule: a lost turn, an unanswered steer, two agents
answering at once, a duplicate message, one account reading another's
conversation, a session the upstream refuses for good, or a compacted
session that forgets what it was still owed. The guard for each is its check in the suite, run against
Postgres by `packages/server/test/store-suite.test.ts`. The suite proved it
can fail: it caught the READ COMMITTED snapshot bug above. Each account check
in guarantee 6 was proved by dropping that method's account filter.

## Boundary

The store owns persistence, ordering, the lease and the queue. It does not
decide addressing, run tools or call models. It never sees a plaintext MCP
token: the server encrypts above it. The hosted platform's accounts and
ledger tables live in the same database but are not part of the store (see
[hosted-platform.md](hosted-platform.md)).

## Failure modes and limits

- **The database is unreachable.** The request fails with a 500; nothing is
  half written, because each guarantee is one transaction.
- **A turn's process dies.** Its lease expires; the next request marks the
  turn `interrupted` and reports it.
- **Lease length.** `DEFAULT_LEASE_MS` is 30 seconds, by founder decision
  (PRD open question 2). Sessions are kept forever by
  founder decision; there is no expiry job.

## Testing

`test/store-suite.test.ts` runs every guarantee against Postgres. A new
adapter adds one file that calls `storeGuarantees` with its own factory; the
factory takes an optional clock, and the store must read its time from it.
`test/receipt-lease-lock.test.ts` and `test/renew-turn-lock.test.ts` hold
the session's row from a second connection to prove `startReceipt` and
`renewTurn` wait for it and see what it wrote (Postgres only).
`test/steer-race.test.ts` stages a steer against a turn that ended after the
steer's load, and against one past its last read.
`test/cancel-while-waiting.test.ts`, `test/steer-after-cancel.test.ts`,
`test/steer-dead-request.test.ts`, `test/call-id-reuse-within-turn.test.ts`,
`test/budget-status.test.ts` and `test/budget-arithmetic.test.ts` (integer
usage, a budget raised or lowered mid-turn) cover this file's later rules through the
server, and `test/session-compaction.test.ts` covers what `load` reads after
a compaction.
`test/session-scheduling.test.ts` covers the same rules through the server:
retried respond and cancel, a request whose load another request outdated,
hand-over on a participant leaving or a raised budget, and a held queue. The
test database is created fresh per package by `test/global-setup.ts`, from
`DATABASE_URL` or the local cluster, and named after the package so parallel
package runs do not drop each other's database.

## Data model

| Table | Holds |
| --- | --- |
| `rally_sessions` | The agent, `budget_limit_micro` and `usage_cost_micro` (`bigint` micro-dollars; `SessionRecord.budgetLimitMicro`, `usageCostMicro`), `usage_by_participant_micro` (integer micro-dollars per participant), `last_sequence`, status, the holding turn and its lease. |
| `rally_participants` | Each participant's name, instructions and tool definitions without tokens. |
| `rally_credentials` | One row per MCP entry: ciphertext and the server's tool list. Participant `''` is the shared entry. |
| `rally_events` | The event log, unique on `(session_id, sequence)`. |
| `rally_client_events` | Every accepted client event id, unique per session. |
| `rally_turns` | Status, acting participant, the starting message, usage as the turn's events report it (`cost` in dollars, converted from the micro-dollars the turn sums). |
| `rally_pending_calls` | Function calls handed to the developer and their state, keyed by Rally's id for the call: an upstream may reuse a call id, even within a turn. |
| `rally_tool_receipts` | One row per MCP call, written before and settled after. |
| `rally_migrations` | Applied migrations, namespaced so the platform's share the table. |

## Changelog

### 2026-12-17 — Sessions move from Durable Objects to Postgres behind an interface

Durable Objects were dropped for their start time, and D1 with them (founder
decisions). Postgres was chosen for row locks and transactions that span the
lease, the queue and the log; Neon was the recommended host
([analysis](postgres-provider-analysis.md)). The store is an interface with a
guarantee suite rather than Postgres code in the server, because self-hosters
asked to bring their own storage, and a suite is the only way to tell them
what an adapter must keep. The lock-then-read split was forced by the suite
finding the snapshot bug; any adapter on a database with statement-level
snapshots must do the same. Review then found client ids lost for entries
with no event, a receipt that could escape an interrupt, and queues stranded
or overspent, so client ids got their own table, receipts a shared lock, and
every write that frees a session one hand-over rule with a hold for spent
credit; the suite grew to check each. A second review found a steer stored
with no turn, because the caller decided it from a stale load and nothing
covered the gap before release, and a renewal that missed the cancel it
waited on, so steers are now decided under the lock and queued at release,
and `renewTurn` reads in a statement of its own. A third review found a
cancelled waiting turn's calls left with no output, which the upstream then
refuses on every later turn, so the cancelling write answers them
(guarantee 12); calls keyed by the upstream's call id, which collide when an
upstream numbers them per response, so pending calls and receipts are keyed
by ids Rally mints; and a late steer queued after a cancel, so a cancelled
release queues none. Sessions began to compact, and the event's shape was
fixed then: `load` had read from the compaction event's own sequence, which
would have dropped the tail the summary keeps, since that tail is older than
the event. The event now names `from_sequence`, and `load` puts its item
first (guarantee 13). Rejected: copying the tail into the event, which stores
it twice and would still lose what another request stored while the summary
was written. A fourth review found usage and the budget kept as `double
precision` dollars and summed as floats, which stop a turn early or late at
the limit, so they are `bigint` micro-dollars and the store's interface says
so in its field names (`budgetLimitMicro`, `usageCostMicro`, `addCost.costMicro`):
a renamed field fails to compile where a changed unit would pass silently.
It also found `releaseTurn` trusting the turn's `budgetReached`, decided from a
limit read at load, which marked a session whose budget was raised mid-turn;
the flag is gone and the store decides from what it holds.
