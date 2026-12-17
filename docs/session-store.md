# The session store

A session is rows in a database. The store is the one interface the server
uses to read and write them, so a self-hoster can bring their own database by
writing an adapter that passes the guarantee suite. Rally ships one adapter,
for Postgres.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/server/src/store/types.ts` | `SessionStore` and its records. The public contract: a change is a major version. |
| `packages/server/src/store/suite.ts` | `storeGuarantees(makeStore)`: the eight guarantees as runnable checks. Exported as `@rally/server/store-suite`. |
| `packages/server/src/store/postgres.ts` | `postgresStore` and `openPostgres`, the connection helper the hosted platform shares. |
| `packages/server/migrations/` | The schema. The authority for every table below. |
| `packages/server/src/store/migrate.ts`, `scripts/migrate.ts` | `migratePostgres`: applies migrations under an advisory lock. |
| `scripts/local-postgres.mjs` | A local Postgres for development and tests (`pnpm db:start`). |

## How it works

Every method takes the account id and the session id. Each write is one
transaction that begins by locking the session's row, so writes to one
session are serial and writes to different sessions never wait on each other.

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

**Connections.** `pool` keeps connections open (Node, Bun, Deno). `client`
opens one connection per call, which is what Hyperdrive expects on Workers,
where a connection cannot outlive its request. The mode is detected from
`navigator.userAgent`.

## Invariants

The eight guarantees, each a check in `suite.ts`:

1. Sequences in a session are unique and increase.
2. A stale lease writes, renews and releases nothing.
3. A client-supplied event id is stored once, under concurrency.
4. Release against a concurrent queue never loses a turn, and queued turns run
   in order.
5. At most one turn holds a session, under ten concurrent appends.
6. No method reads or writes another account's session.
7. A waiting turn holds without a lease, is not interrupted, and resumes when
   its last call is answered.
8. A message and the turn it starts are stored in one transaction.

Breaking any of them breaks a user-visible rule: a lost turn, two agents
answering at once, a duplicate message, or one account reading another's
conversation. The guard for each is its check in the suite, run against
Postgres by `packages/server/test/store-suite.test.ts`. The suite proved it
can fail: it caught the READ COMMITTED snapshot bug above.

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
- **Lease length.** `DEFAULT_LEASE_MS` is 30 seconds, proposed and not yet
  confirmed by the team (PRD open question 2). Sessions are kept forever by
  founder decision; there is no expiry job.

## Testing

`test/store-suite.test.ts` runs every guarantee against Postgres. A new
adapter adds one file that calls `storeGuarantees` with its own factory. The
test database is created fresh per package by `test/global-setup.ts`, from
`DATABASE_URL` or the local cluster, and named after the package so parallel
package runs do not drop each other's database.

## Data model

| Table | Holds |
| --- | --- |
| `rally_sessions` | The agent, budget, usage totals, `last_sequence`, status, the holding turn and its lease. |
| `rally_participants` | Each participant's name, instructions and tool definitions without tokens. |
| `rally_credentials` | One row per MCP entry: ciphertext and the server's tool list. Participant `''` is the shared entry. |
| `rally_events` | The event log, unique on `(session_id, sequence)` and on the client id. |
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
snapshots must do the same.
