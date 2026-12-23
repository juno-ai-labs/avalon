# The session store

A session is rows in a database. The store is the one interface the server
uses to read and write them, so a self-hoster can bring their own database by
writing an adapter that passes the guarantee suite. Rally ships one adapter,
for Postgres.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/server/src/store/types.ts` | `SessionStore` and its records. The public contract: a change is a major version. |
| `packages/server/src/store/suite.ts` | `storeGuarantees(makeStore)`: the eighteen guarantees as runnable checks. Exported as `@rally/server/store-suite`. |
| `packages/server/src/store/postgres.ts` | `postgresStore`; `openPostgres`, the connection helper the hosted platform shares; `postgresRequestScope` and `postgresFor`, one connection per request on Workers. |
| `packages/server/migrations/` | The schema. The authority for every table below. |
| `packages/server/src/store/migrate.ts`, `scripts/migrate.ts` | `migratePostgres`: applies migrations under an advisory lock. |
| `scripts/local-postgres.mjs` | A local Postgres for development and tests (`pnpm db:start`). |

## How it works

Every method takes the account id and the session id. Each write that
decides from what is stored (`append`, `releaseTurn`, `update`, the
participant writes) is one transaction that begins by locking the session's
row, so writes to one session are serial and writes to different sessions
never wait on each other. `putToolList` and `settleReceipt` are single
statements that need no read first. An `append` settles the MCP receipts
whose calls its events report (`settleReceipts`) in its own write, so a call
costs no round trip of its own after it is answered; `settleReceipt` alone
is for a call whose item is never appended, such as one whose turn lost its
lease first.

**A decided write is five round trips.** `BEGIN`, the lock, the read under
it, one write, `COMMIT`. The write is one statement: a data-modifying CTE for
each part present (events, client ids, new turns, turn changes, new and
settled pending calls, a participant joining or leaving, a credential set
replaced, MCP receipts settled) with the `UPDATE` of the session's row as the main statement. A
first message's `append` was eight round trips, one per part. Every CTE reads
the snapshot the statement started with, so **no statement updates a row it
also inserts**: a turn inserted by the write carries the status it ends the
write with (`handOver` and a cancel change it in memory, never through a
turn update), only calls already waiting are settled, and a credential set is
replaced by upserting the entries kept and deleting the rest. The read under
the lock also returns the participant a participant write names, so
`putParticipant` knows whether they join or update without a statement of
its own. Pipelining the five (pg's `pipeline` mode) would make them two, but
Hyperdrive's support for it is not verified, so it is not used.

**A create is one statement, and is not read back.** One `INSERT` of the
session with CTEs for the roster, the credentials and the imported items,
under one clock read (`WITH n AS (SELECT now)`); the children's foreign keys
are checked at the statement's end, after the session row exists. `create`
returns what only the store knows, the creation time and the last sequence,
and the route builds the session's view from its own input. That is why
`load`'s roster order is fixed in code point order (`COLLATE "C"`) for those
who joined together, whatever the database's locale: the route sorts the
same way.

**`loadHead` reads the session without its transcript.** One statement: the
session's row and its roster, as `load` returns them. Reading a session,
updating it and putting a participant use it, where they had read the whole
transcript to discard it. `update` returns the same head from its write
(`RETURNING`), so a route answers from it unless the write handed a turn the
session, which changes the session again before the answer. `renewTurn` is two statements on one
connection: the update, which waits for any write that holds the row, records
the turn's read-through and returns the budget, then the read of the cancel
flag and the events after the turn's last read. In
one statement the read would see the snapshot taken before the write it
waited on, and miss that write's cancel or steer. It needs no transaction:
the update has committed, and the read only has to start after it.

**A receipt starts under a shared lock, in one statement.** `startReceipt`
is `WITH held AS (SELECT 1 ... lease matches ... FOR SHARE) INSERT ... SELECT
... FROM held`. `FOR SHARE` waits for a write that holds the row, such as an
interrupt marking the turn's receipts `unknown`; after the wait, READ
COMMITTED checks the row's latest version against the lease again, so a
lease the interrupt took away yields no row and nothing is inserted. An
`INSERT ... SELECT` without the lock reads the lease from its snapshot and
could start a receipt the interrupt never marked
(`test/receipt-lease-lock.test.ts` fails without `FOR SHARE`). It is not `FOR
UPDATE` because a program's calls made together start receipts at once and
need not wait on one another. It was four round trips (`BEGIN`, the lock, the
insert, `COMMIT`) on every MCP call.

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
holder is running a turn for its author when the write runs, and that turn
has no cancel recorded, by an earlier write or an earlier entry of the same
one; the caller's load may be out of date. A steer that joined a cancelled
turn would get no answer, since a cancelled turn queues none. A turn that ends passes `readThrough`, the sequence
through which it gave its author's steers to the model, and `releaseTurn`
queues one turn for any steer stored after it, with a
`session.message.requeued` event for each. A steer is found by its item's
`delivery: "steer"`. Two releases are exempt: a turn released to wait on the
developer, which reads the whole transcript when it resumes, and a cancelled
turn, because a cancel or its author leaving stops what they asked for, the
steer included. A turn whose cancel was recorded while it ran is settled
`cancelled` at release instead of waiting. An interrupt repair queues a turn
the same way for its author's steers stored after the turn's read-through
as last recorded, unless the turn was cancelled: a steer can join a turn
whose request is already gone, while its lease is live. The read-through
(`lease_read_through`) is set to a grant's last sequence when a turn is given
the session, and `renewTurn` advances it to the `readThrough` the turn
passes, in the update it already makes. The turn's last event is not a
bound: a turn stores its answer without having read the steers stored
before it.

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
`session.compaction` event (`CompactionEvent`): the `compaction` item with
the summary, and `from_sequence`, the first sequence the summary does not
cover. It is appended after the turn's release, with no lease, so the append
names the latest compaction its own read saw (`ifLatestCompaction`, null for
none) and is written only if that is still the latest under the lock: of two
that overlap, the first written wins. The latest compaction's sequence is a
column of the read under the lock, asked for only by such an append, so the
compare costs no statement. `load` returns the latest one's item
first and then every `session.item.done` from `from_sequence` on, in sequence
order, so the kept tail, which is older than the event, and anything stored
while the summary was written both survive. Earlier items and earlier
compactions are not read. The latest compaction is one row of a partial
index (`rally_events_compaction`, on `(session_id, sequence DESC)` where the
type is `session.compaction`), read once (`MATERIALIZED`); the items are a
range of the primary key from its `from_sequence`, and the compaction's item
is put first in code. Finding the latest by `max(sequence)` over the whole
log and filtering every event cost a compacted session of 20,000 events 60 ms
and 50,000 buffers; this costs 1.4 ms. The event is the server's own record: `listEvents`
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

**Connections.** The mode is detected from `navigator.userAgent`. `pool`
(Node, Bun, Deno) keeps connections open in one pool per process, which keeps
an idle connection 5 minutes and always keeps one (`NODE_POOL_IDLE_MS`,
`NODE_POOL_MIN`, founder decision 2026-12-17; pg's default of 10 seconds and
none made a request after a quiet spell pay a new connection first). On
Workers a connection cannot outlive its request, and **a request has one
connection**, by founder decision (2026-12-17): `postgresRequestScope` is the
server's `requestScope`, which opens a pool of at most one connection per
request, connected by its first statement, and hands it to every port
through the request's `env`; `postgresFor(env, url)` finds it, for the store
and for the hosted platform's accounts and ledger. The server closes it once
the response and all work the request handed to `waitUntil` have settled,
without the response waiting. At most one connection serializes what the
request sends: a transaction has it to itself, and a lease renewal that
comes due mid-transaction waits for the `COMMIT`. Without a scope, `client`
mode opens a connection per call, as it did for every call before: a session
turn opened seven, three before its first byte.

## Invariants

The eighteen guarantees, each a check in `suite.ts`:

1. Sequences in a session are unique and increase.
2. A stale lease writes, renews, releases and starts receipts for nothing.
3. A client-supplied event id is stored once, under concurrency, including
   for an entry that stores no event (a respond, a cancel), and `load`
   reports which of a request's client ids are stored.
4. Release against a concurrent queue never loses a turn, and queued turns run
   in order. A held queue waits for the next scheduling write; a participant
   leaving or a raised budget starts the next queued turn in the same write.
   A write that brings usage to the limit hands over nothing; usage is summed
   exactly in micro-dollars, an append reports the stored usage and the
   limit, a renewal the limit, and a limit raised while a turn ran leaves its
   release free to hand over.
5. At most one turn holds a session, under ten concurrent appends.
6. No method reads or writes another account's session, each one checked
   against state the owner really has.
7. A waiting turn holds without a lease, is not interrupted, and resumes when
   its last call is answered. Calls are keyed by Rally's id: two waits on the
   same upstream call id in one turn keep both calls.
8. A message and the turn it starts are stored in one transaction.
9. An interrupted turn's started receipts are reported `unknown`, and its
   lease starts no more. This check passes `makeStore` a clock and fails if
   the store ignores it.
10. A steer joins only its author's running turn, decided under the lock,
    and not one with a cancel recorded; otherwise it is queued. A steer
    stored after the turn's last read is queued at release.
11. A repair is checked again under the lock: a lease renewed after the
    caller's load is not interrupted, and a call answered after it gets no
    second output.
12. A turn cancelled while it waits, or at the release that would have it
    wait, answers every call it handed out, and holds the session no more.
13. After a `session.compaction`, `load` returns its summary item first, then
    every transcript item from its `from_sequence` on, and nothing older; a
    later compaction replaces it; the event list never shows one.
14. An interrupt repair queues one turn for its author's steers after the
    turn's recorded read-through, even when the turn stored events after
    them, and none for a steer a renewal recorded as read; a cancelled turn
    queues none, at an interrupt or at its release.
15. `create` returns the creation time and last sequence `load` then reads;
    `loadHead`, and the head `update` returns, are the row and roster `load`
    reads, the roster in the order they joined and by id in code point
    order among those who joined together.
16. An append that reports an MCP call settles its receipt in the same
    write; an append refused for a stale lease settles nothing.
17. A compaction appended with `ifLatestCompaction` is written only if the
    session's latest compaction is still the one named, its cost included.
18. `load` returns each item with its event's `turn_id`, null for a person's
    message, and, from the same window, the turn id, message id and sequence of
    each `session.turn.created` event with its turn's `messageSequence`
    (`turnStarts`), which for a respond is later than its message's, or
    equal when that message was the last event stored, as a steer that joined
    a turn can be, and the
    message and turn ids of each `session.message.requeued` event (`requeued`).
    A turn reads by them where the agent first read each message
    (`readingOrder` in `rally-server.md`).

Breaking any of them breaks a user-visible rule: a lost turn, an unanswered steer, two agents
answering at once, a duplicate message, one account reading another's
conversation, a session the upstream refuses for good, or a compacted
session that forgets what it was still owed, or a queued turn whose model
input ends with another turn's answer. The guard for each is its check in the suite, run against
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
`test/sessions.test.ts` (acceptance 9) counts the statements a session turn
sends before its model call: one for `load`, five for `append`.
`test/request-connection.test.ts` runs the server with one connection per
request and counts one for a create and one for a turn that renews its
lease, each ended after its request. `test/session-create-view.test.ts`
compares a create's answer with a read that follows it, and counts one
statement for the create.
`test/receipt-lease-lock.test.ts` and `test/renew-turn-lock.test.ts` hold
the session's row from a second connection to prove `startReceipt` and
`renewTurn` wait for it and see what it wrote (Postgres only).
`test/steer-race.test.ts` stages a steer against a turn that ended after the
steer's load, and against one past its last read.
`test/cancel-while-waiting.test.ts`, `test/steer-after-cancel.test.ts`,
`test/steer-dead-request.test.ts` (a steer before the turn's answer, and
none requeued after a cancel or a removal), `test/call-id-reuse-within-turn.test.ts`,
`test/budget-status.test.ts` and `test/budget-arithmetic.test.ts` (integer
usage, a budget raised or lowered mid-turn) cover this file's later rules through the
server, and `test/session-compaction.test.ts` covers what `load` reads after
a compaction. `test/turn-path.test.ts` counts the store calls an MCP call
makes through the server: its receipt started beside its credential read,
and no `settleReceipt` once its item is appended.
`test/session-scheduling.test.ts` covers the same rules through the server:
retried respond and cancel, a request whose load another request outdated,
hand-over on a participant leaving or a raised budget, and a held queue. The
test database is created fresh per package by `test/global-setup.ts`, from
`DATABASE_URL` or the local cluster, and named after the package so parallel
package runs do not drop each other's database.

## Data model

| Table | Holds |
| --- | --- |
| `rally_sessions` | The agent, `budget_limit_micro` and `usage_cost_micro` (`bigint` micro-dollars; `SessionRecord.budgetLimitMicro`, `usageCostMicro`), `usage_by_participant_micro` (integer micro-dollars per participant), `last_sequence`, status, the holding turn, its lease, and `lease_read_through`, the sequence through which it gave steers to the model. |
| `rally_participants` | Each participant's name, instructions and tool definitions without tokens. |
| `rally_credentials` | One row per MCP entry: ciphertext and the server's tool list. Participant `''` is the shared entry. |
| `rally_events` | The event log, unique on `(session_id, sequence)`, with a partial index on compactions for `load`. |
| `rally_client_events` | Every accepted client event id, unique per session. |
| `rally_turns` | Status, acting participant, the starting message, usage as the turn's events report it (`cost` in dollars, converted from the micro-dollars the turn sums). |
| `rally_pending_calls` | Function calls handed to the developer and their state, keyed by Rally's id for the call: an upstream may reuse a call id, even within a turn. A partial index holds the waiting ones, which every write reads under its lock. |
| `rally_tool_receipts` | One row per MCP call, written before and settled after. |
| `rally_migrations` | Applied migrations, namespaced so the platform's share the table. |

## Changelog

### 2026-12-22 — `load` says which message each turn is for

**What changed:** `turnStarts` holds each turn's id, start, message id and
queue position (`messageSequence`), where it held only the start, and
`requeued` holds the turn id beside the message id (guarantee 18).

**Why:** A turn has to leave out the messages other queued turns will answer,
and place each message where its own turn read it.

**Considered and rejected:** A second read for the queue, which every turn
would pay for: `load` joins the turns to the events it already reads, in one
scan. A field
on the public `session.turn.created` event that marks a respond, when a turn's
queue position already tells it from the message's own turn.

**Consequences:** An adapter written against the earlier shapes must change.
The reasons are in [rally-server.md](rally-server.md#changelog).

Shipped in [#1768](https://github.com/juno-ai-labs/avalon/pull/1768).

### 2026-12-17 — Sessions live in Postgres behind an interface

Durable Objects were ruled out for their start time, and D1 with them
(founder decisions). Postgres was chosen for row locks and transactions that
span the lease, the queue and the log; the hosted database is PlanetScale.
The store is an interface with a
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
the flag is gone and the store decides from what it holds, and `renewTurn`
returns the limit too, from the update it already makes. That review found
the store's contract had moved without the suite (calls keyed by Rally's id,
`storedClientIds`, the usage an append reports, the interrupt requeue), so
each is now a check, as the rule requires. It found a steer sent after a
cancel joined the cancelled turn, whose release queues no steer, so the
message got no answer; a cancel recorded in the same or an earlier write now
keeps a steer out. And it found the interrupt repair bounding unread steers
by the turn's last event, which a turn writes without reading the steers
before it, so a steer stored just before the turn's answer was lost; the
turn's read-through is now recorded at grant and by each renewal, in the
statement each already runs (guarantee 14). Rejected: a column on
`rally_turns`, which would cost the renewal a second update. A latency
review then counted round trips, the cost developers testing Rally feel
first: a first message's `append` sent eight statements, a create six to
nine plus a full `load` to answer, `startReceipt` four on every MCP call, and
`load` read every event of a compacted session. So a decided write is now
one statement of CTEs after its lock and read (five round trips, the lock
still its own statement), a create one statement that is never read back
(so `create` returns its time and last sequence, and the roster's order is
pinned to code points), `startReceipt` one statement whose `FOR SHARE`
still waits for an interrupt, and `load` starts at the latest compaction
through a partial index; management routes read `loadHead` instead of the
transcript (guarantee 15). Rejected: pg's pipelining, which would make the
five two but is unverified on Hyperdrive. Workers opened a connection per
call, seven for one turn; the founder chose one per request, shared by
every port and closed after the request's last `waitUntil` work, and a Node
pool that keeps one connection 5 minutes. A future change must keep a
statement from updating a row a sibling CTE inserts, and must not hold a
request's one connection while waiting on another call through it. The same
review moved an MCP call's settlement into the append that stores its item,
a CTE of that write, since the call's two writes followed one another
anyway (guarantee 16); and compaction moved after the turn's release, which
left its append with no lease to fence it, so it names the latest compaction
its read saw and the store compares that under the lock (guarantee 17), in
the lock's read rather than a statement of its own. Rejected: gating every
CTE of the write on that compare, which would complicate every write for one
off the answer's path. Guarantee 18 records what a turn needs to read the
transcript in the order the agent read it: each item's turn id, which the
Postgres store already returned, and the turn starts and requeued steers,
read by the items' own query (one statement, a few more rows). A store that
dropped them would send a queued turn's model a transcript ending with the
wrong answer, and every later turn one where an answer replies to a message
sent after it. Rejected: returning only the current turn's message
sequence, which fixed the queued turn and left every later turn misreading
the same history.
