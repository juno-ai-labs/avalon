# The session store

A session is rows in a database. The store is the one interface the server
uses to read and write them, so a self-hoster can bring their own database by
writing an adapter that passes the guarantee suite. Rally ships one adapter,
for Postgres.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/server/src/store/types.ts` | `SessionStore` and its records. The public contract: a change is a major version. |
| `packages/server/src/store/suite.ts` | `storeGuarantees(makeStore)`: the nine guarantees as runnable checks. Exported as `@rally/server/store-suite`. |
| `packages/server/src/store/postgres.ts` | `postgresStore` and `openPostgres`, the connection helper the hosted platform shares. |
| `packages/server/migrations/` | The schema. The authority for every table below. |
| `packages/server/src/store/migrate.ts`, `scripts/migrate.ts` | `migratePostgres`: applies migrations under an advisory lock. |
| `scripts/local-postgres.mjs` | A local Postgres for development and tests (`pnpm db:start`). |

## How it works

Every method takes the account id and the session id. Each write that
decides from what is stored (`append`, `releaseTurn`, `update`, the
participant writes) is one transaction that begins by locking the session's
row, so writes to one session are serial and writes to different sessions
never wait on each other. `renewTurn`, `putToolList` and `settleReceipt` are
single statements that need no read first.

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
The write returns the lease, and the request that made it runs the turn.
`releaseTurn` with `budgetReached` or `holdQueue` leaves the queue instead; a
turn stopped because the account ran out of credit passes `holdQueue`, so the
queue does not run more model calls past zero. The next write that schedules,
such as the next message after a top-up, starts the oldest.

**Client event ids have their own table.** Every accepted entry's client id is
stored in `rally_client_events`, whether or not the entry stored an event. A
respond or a cancel stores none, and its retry must still be a duplicate: a
retried respond would start a second turn, and a retried cancel would cancel
the next one. A cancel without a turn id names whichever turn holds the
session when the write runs, resolved under the lock.

**Connections.** `pool` keeps connections open (Node, Bun, Deno). `client`
opens one connection per call, which is what Hyperdrive expects on Workers,
where a connection cannot outlive its request. The mode is detected from
`navigator.userAgent`.

## Invariants

The eight guarantees, each a check in `suite.ts`:

1. Sequences in a session are unique and increase.
2. A stale lease writes, renews, releases and starts receipts for nothing.
3. A client-supplied event id is stored once, under concurrency, including
   for an entry that stores no event (a respond, a cancel).
4. Release against a concurrent queue never loses a turn, and queued turns run
   in order. A held queue waits for the next scheduling write; a participant
   leaving or a raised budget starts the next queued turn in the same write.
5. At most one turn holds a session, under ten concurrent appends.
6. No method reads or writes another account's session, each one checked
   against state the owner really has.
7. A waiting turn holds without a lease, is not interrupted, and resumes when
   its last call is answered.
8. A message and the turn it starts are stored in one transaction.
9. An interrupted turn's started receipts are reported `unknown`, and its
   lease starts no more. This check passes `makeStore` a clock and fails if
   the store ignores it.

Breaking any of them breaks a user-visible rule: a lost turn, two agents
answering at once, a duplicate message, or one account reading another's
conversation. The guard for each is its check in the suite, run against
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
`test/receipt-lease-lock.test.ts` holds the session's row from a second
connection to prove `startReceipt` waits for it (Postgres only).
`test/session-scheduling.test.ts` covers the same rules through the server:
retried respond and cancel, a request whose load another request outdated,
hand-over on a participant leaving or a raised budget, and a held queue. The
test database is created fresh per package by `test/global-setup.ts`, from
`DATABASE_URL` or the local cluster, and named after the package so parallel
package runs do not drop each other's database.

## Data model

| Table | Holds |
| --- | --- |
| `rally_sessions` | The agent, budget, usage totals, `last_sequence`, status, the holding turn and its lease. |
| `rally_participants` | Each participant's name, instructions and tool definitions without tokens. |
| `rally_credentials` | One row per MCP entry: ciphertext and the server's tool list. Participant `''` is the shared entry. |
| `rally_events` | The event log, unique on `(session_id, sequence)`. |
| `rally_client_events` | Every accepted client event id, unique per session. |
| `rally_turns` | Status, acting participant, the starting message, usage. |
| `rally_pending_calls` | Function calls handed to the developer and their state. |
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
credit; the suite grew to check each.
