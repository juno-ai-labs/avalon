import pg from "pg";
import { RallyError } from "../errors";
import { mintId } from "../ids";
import type {
  AppendInput,
  AppendResult,
  CreatedSession,
  CredentialRecord,
  Lease,
  LoadedSession,
  NewEvent,
  NewSession,
  ParticipantRecord,
  PendingCallRecord,
  ReceiptKey,
  ReceiptRecord,
  ReceiptSettlement,
  ReceiptStart,
  ReleaseInput,
  ReleaseResult,
  RenewResult,
  SessionChanges,
  SessionHead,
  SessionRecord,
  SessionUpdate,
  SessionStore,
  StoredEvent,
  TurnRecord,
} from "./types";
import { FUNCTION_RESULT_WAIT_MS, TURN_CANCELLED_OUTPUT } from "./types";

export interface PostgresStoreOptions {
  /**
   * How long a running turn holds the session without renewing. Proposed 30
   * seconds, not yet confirmed (PRD open question 2).
   */
  leaseMs?: number;
  /** A clock the caller controls, in milliseconds since the epoch. Defaults to the database's clock. */
  clock?: () => number | undefined;
  /**
   * `pool` keeps connections open between calls (Node, Bun, Deno). `client`
   * opens one connection per call, which is what Hyperdrive expects on Workers,
   * where a connection cannot outlive the request that opened it. A store
   * given a request's own connection (`postgresRequestScope`) uses that
   * instead, and this is not read.
   */
  connections?: "pool" | "client";
}

export const DEFAULT_LEASE_MS = 30_000;

/**
 * How long the Node pool keeps an idle connection, and how many it keeps
 * however long they idle: 5 minutes and 1, by founder decision (2026-12-17).
 * pg's default, 10 seconds and none, made a request after a quiet spell pay a
 * new connection (a TCP and TLS handshake and Postgres's startup) before its
 * first statement. The cost of keeping one is one idle backend per process.
 */
export const NODE_POOL_IDLE_MS = 300_000;
export const NODE_POOL_MIN = 1;

/** Postgres returns bigint as text by default; every bigint here fits a double. */
const types = {
  getTypeParser: (oid: number, format?: "text" | "binary") =>
    oid === 20 ? (value: string) => Number(value) : pg.types.getTypeParser(oid, format),
};

export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Db {
  run<T>(fn: (query: Query) => Promise<T>): Promise<T>;
  transaction<T>(fn: (query: Query) => Promise<T>): Promise<T>;
}

const pools = new Map<string, pg.Pool>();

function isWorkers(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}

/** A connection borrowed for one `run` or `transaction`, and how to give it back. */
type Borrowed = { client: pg.ClientBase; release(): void };

/** `run` and `transaction` over whatever lends a connection. */
function dbOver(borrow: () => Promise<Borrowed>): Db {
  const withConnection = async <T>(fn: (client: pg.ClientBase) => Promise<T>): Promise<T> => {
    const { client, release } = await borrow();
    try {
      return await fn(client);
    } finally {
      release();
    }
  };
  const queryOn = (client: pg.ClientBase): Query => async (sql, params = []) =>
    (await client.query(sql, params)).rows;
  return {
    run: (fn) => withConnection((client) => fn(queryOn(client))),
    transaction: (fn) =>
      withConnection(async (client) => {
        await client.query("BEGIN");
        try {
          const result = await fn(queryOn(client));
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
      }),
  };
}

function sharedPool(connectionString: string): pg.Pool {
  let pool = pools.get(connectionString);
  if (!pool) {
    pool = new pg.Pool({ connectionString, types, idleTimeoutMillis: NODE_POOL_IDLE_MS, min: NODE_POOL_MIN });
    pools.set(connectionString, pool);
  }
  return pool;
}

/**
 * A connection to Postgres in the shape the store uses: `run` for one or more
 * statements on one connection, `transaction` for statements that commit
 * together. Exported so an adapter beside the store (the hosted platform's
 * accounts and ledger) shares its pools and its Workers handling. In `client`
 * mode each call opens its own connection; a request that makes several
 * calls shares one through `postgresRequestScope` instead.
 */
export function openPostgres(connectionString: string, mode: "pool" | "client" = isWorkers() ? "client" : "pool"): Db {
  if (mode === "client") {
    return dbOver(async () => {
      const client = new pg.Client({ connectionString, types });
      await client.connect();
      // Not awaited: the caller's answer does not wait on the goodbye.
      return { client, release: () => void client.end().catch(() => undefined) };
    });
  }
  return dbOver(async () => {
    const client = await sharedPool(connectionString).connect();
    return { client, release: () => client.release() };
  });
}

/** One request's connection: opened by its first statement, ended by `close`. */
export interface RequestDb extends Db {
  close(): Promise<void>;
}

/**
 * One connection for one request (Workers), by founder decision
 * (2026-12-17): the hosted platform's key check, the store and metering
 * share it, where each call had opened its own, three before a turn's first
 * byte. A pool of at most one connection serializes what the request sends:
 * a transaction has the connection to itself, and a lease renewal that comes
 * due mid-transaction waits for its COMMIT rather than land inside it. Its
 * idle timer is off; `close` ends it. In `pool` mode (Node) it is the shared
 * pool, and `close` does nothing.
 */
export function openRequestPostgres(connectionString: string, mode: "pool" | "client" = isWorkers() ? "client" : "pool"): RequestDb {
  if (mode === "pool") return { ...openPostgres(connectionString, "pool"), close: async () => undefined };
  const pool = new pg.Pool({ connectionString, types, max: 1, idleTimeoutMillis: 0 });
  return {
    ...dbOver(async () => {
      const client = await pool.connect();
      return { client, release: () => client.release() };
    }),
    close: () => pool.end().catch(() => undefined),
  };
}

/** Each request's connection, keyed by the `env` its scope gave the request. */
const requestDbs = new WeakMap<object, Db>();

/**
 * A `requestScope` for `createRallyServer` that opens one Postgres connection
 * per request on Workers (`openRequestPostgres`), for every port that finds
 * its database with `postgresFor`. In `pool` mode it changes nothing.
 */
export function postgresRequestScope(
  connectionString: (env: Record<string, unknown>) => string,
  mode: "pool" | "client" = isWorkers() ? "client" : "pool",
): (env: Record<string, unknown>) => { env: Record<string, unknown>; close(): Promise<void> } {
  return (env) => {
    if (mode === "pool") return { env, close: async () => undefined };
    const db = openRequestPostgres(connectionString(env), mode);
    // A copy per request: on Workers one `env` object serves every request in the isolate.
    const scoped = { ...env };
    requestDbs.set(scoped, db);
    return { env: scoped, close: () => db.close() };
  };
}

/**
 * Where a deployment's Postgres is: the Hyperdrive binding `HYPERDRIVE` when
 * the Worker has one, else `DATABASE_URL`, a direct connection string, which
 * also serves Node. Hyperdrive keeps warm connections near the database, so a
 * request skips the TCP, TLS and login round trips a direct connection pays;
 * either works. Neither set is a 500 that names both.
 */
export function postgresUrl(env: Record<string, unknown>): string {
  const hyperdrive = (env.HYPERDRIVE as { connectionString?: unknown } | undefined)?.connectionString;
  const url = typeof hyperdrive === "string" ? hyperdrive : env.DATABASE_URL;
  if (typeof url === "string" && url !== "") return url;
  throw new RallyError(500, "database_not_configured", "This deployment has no database: set DATABASE_URL, or bind a Hyperdrive configuration as HYPERDRIVE.");
}

/** The request's own connection when `postgresRequestScope` opened one for this `env`, else `openPostgres`. */
export function postgresFor(env: Record<string, unknown>, connectionString: string): Db {
  return requestDbs.get(env) ?? openPostgres(connectionString);
}

/** Closes the pools `postgresStore` opened. For tests and scripts that exit. */
export async function closePostgresPools(): Promise<void> {
  const open = [...pools.values()];
  pools.clear();
  await Promise.all(open.map((pool) => pool.end()));
}

/** The database's clock, or the caller's, in milliseconds. `$1` is the caller's clock or null. */
const NOW = "coalesce($1::bigint, (extract(epoch from clock_timestamp()) * 1000)::bigint)";

/** The empty participant id that stands for the agent's shared entries. */
const SHARED = "";

const EVENT_JSON = `json_build_object('sequence', e.sequence, 'id', e.id, 'type', e.type, 'turn_id', e.turn_id, 'payload', e.payload, 'created_at', e.created_at)`;

/**
 * The current participants of the session `s`, in the order they joined, and
 * among those who joined together by id in code point order (`COLLATE "C"`,
 * UTF-8 byte order), whatever the database's locale: a create builds the
 * same order from its input without reading it back.
 */
const PARTICIPANTS_JSON = `(SELECT coalesce(json_agg(json_build_object('id', p.id, 'name', p.name, 'instructions', p.instructions, 'tools', p.tools, 'metadata', p.metadata) ORDER BY p.joined_sequence, p.id COLLATE "C"), '[]')
  FROM rally_participants p WHERE p.session_id = s.id AND p.left_sequence IS NULL)`;

interface EventRow {
  sequence: number;
  id: string;
  type: string;
  turn_id: string | null;
  payload: Record<string, unknown>;
  created_at: number;
}

interface SessionRow {
  id: string;
  account_id: string;
  status: SessionRecord["status"];
  agent: Record<string, unknown>;
  budget_limit_micro: number | null;
  usage_cost_micro: number;
  usage_by_participant_micro: Record<string, number>;
  last_sequence: number;
  metadata: Record<string, unknown>;
  holder_turn_id: string | null;
  lease_token: string | null;
  lease_expires_at: number | null;
  lease_read_through: number | null;
  created_at: number;
}

/** The session's row and its current participants. */
interface HeadRow {
  session: SessionRow;
  participants: ParticipantRecord[];
}

function toHead(row: HeadRow): SessionHead {
  return { session: toSession(row.session), participants: row.participants };
}

/** A credential entry as the credentials table stores it, its owner aside. */
function credentialRow(credential: CredentialRecord) {
  return { server_label: credential.serverLabel, server_url: credential.serverUrl, ciphertext: credential.ciphertext, tool_list: credential.toolList };
}

interface TurnRow {
  id: string;
  status: TurnRecord["status"];
  on_behalf_of: string | null;
  message_id: string | null;
  message_sequence: number;
  agent: Record<string, unknown>;
  usage: TurnRecord["usage"];
  cancel_requested: boolean;
  created_at: number;
}

interface PendingRow {
  id: string;
  call_id: string;
  turn_id: string;
  name: string;
  arguments: string;
  on_behalf_of: string | null;
  parent_id: string | null;
  status: PendingCallRecord["status"];
  output: unknown;
  is_error: boolean;
  emitted_at: number;
}

function toEvent(row: EventRow): StoredEvent {
  return {
    ...row.payload,
    id: row.id,
    sequence: row.sequence,
    type: row.type,
    turn_id: row.turn_id,
    created_at: Math.floor(row.created_at / 1000),
  };
}

function toSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    status: row.status,
    agent: row.agent,
    budgetLimitMicro: row.budget_limit_micro,
    usageCostMicro: row.usage_cost_micro,
    usageByParticipantMicro: row.usage_by_participant_micro,
    lastSequence: row.last_sequence,
    metadata: row.metadata,
    createdAt: row.created_at,
    holderTurnId: row.holder_turn_id,
    leaseExpiresAt: row.lease_expires_at,
  };
}

function toTurn(row: TurnRow): TurnRecord {
  return {
    id: row.id,
    status: row.status,
    onBehalfOf: row.on_behalf_of,
    messageId: row.message_id,
    messageSequence: row.message_sequence,
    agent: row.agent,
    usage: row.usage,
    cancelRequested: row.cancel_requested,
  };
}

function toPending(row: PendingRow): PendingCallRecord {
  return {
    id: row.id,
    callId: row.call_id,
    turnId: row.turn_id,
    name: row.name,
    arguments: row.arguments,
    onBehalfOf: row.on_behalf_of,
    parentId: row.parent_id,
    status: row.status,
    emittedAt: row.emitted_at,
    output: row.output,
    isError: row.is_error,
  };
}

/** Events built inside one transaction, numbered from the session's last sequence. */
class EventBatch {
  readonly rows: EventRow[] = [];

  constructor(public sequence: number, private readonly now: number) {}

  add(event: NewEvent): number {
    const { type, turn_id: turnId, ...payload } = event;
    this.sequence += 1;
    this.rows.push({
      sequence: this.sequence,
      id: mintId("evt"),
      type,
      turn_id: turnId ?? null,
      payload,
      created_at: this.now,
    });
    return this.sequence;
  }

  get events(): StoredEvent[] {
    return this.rows.map(toEvent);
  }
}

/**
 * Changes to pending calls, keyed by Rally's id for the call: an upstream may
 * reuse a call id, even within one turn, so a call id does not name a call.
 */
type PendingUpdates = Map<string, Pick<PendingRow, "id" | "status"> & Partial<PendingRow>>;

function settleCall(updates: PendingUpdates, call: PendingRow, changes: Pick<PendingRow, "status"> & Partial<PendingRow>): void {
  updates.set(call.id, { id: call.id, ...changes });
}

/** The output stored for a call: what the model reads in its place. */
function callOutput(call: Pick<PendingRow, "turn_id" | "call_id" | "parent_id">, output: unknown): NewEvent {
  return {
    type: "session.item.done",
    turn_id: call.turn_id,
    item: { type: "function_call_output", id: mintId("fco"), call_id: call.call_id, output, ...(call.parent_id ? { parent_id: call.parent_id } : {}) },
  };
}

/**
 * Answers the calls of a turn cancelled while they wait. Every top-level
 * `function_call` is sent to the model on every later turn, and an upstream
 * refuses a call with no output, so a call left unanswered would make the
 * session unusable.
 */
function answerCancelled(batch: EventBatch, updates: PendingUpdates, calls: readonly PendingRow[]): void {
  for (const call of calls) {
    settleCall(updates, call, { status: "cancelled", output: TURN_CANCELLED_OUTPUT, is_error: true });
    batch.add(callOutput(call, TURN_CANCELLED_OUTPUT));
  }
}

const byQueue = (left: TurnRow, right: TurnRow) => left.message_sequence - right.message_sequence || left.created_at - right.created_at;

/**
 * `session.turn.queued` for a turn left queued: `behind` is the turn it waits
 * for, the holder or else the turn ahead of it in the queue, and null when
 * nothing is ahead (the queue is held).
 */
function queuedEvent(turn: TurnRow, holder: TurnRow | null, queued: readonly TurnRow[]): NewEvent {
  const order = [...queued].sort(byQueue);
  const ahead = order[order.indexOf(turn) - 1];
  return {
    type: "session.turn.queued",
    turn_id: turn.id,
    on_behalf_of: turn.on_behalf_of,
    message_id: turn.message_id,
    behind: holder?.id ?? ahead?.id ?? null,
  };
}

/**
 * A turn of its own for steers the turn they joined never gave the model,
 * queued in their place with a `session.message.requeued` for each, so they
 * get an answer rather than none. Null when there are none.
 */
function requeueSteers(batch: EventBatch, steers: readonly EventRow[], acting: string | null, agent: Record<string, unknown>, now: number): TurnRow | null {
  const late = steers.filter((event) => ((event.payload.item as { author?: string } | undefined)?.author ?? null) === acting);
  if (late.length === 0) return null;
  const turn: TurnRow = {
    id: mintId("turn"),
    status: "queued",
    on_behalf_of: acting,
    message_id: String((late.at(-1)!.payload.item as { id?: unknown }).id),
    message_sequence: late[0]!.sequence,
    agent,
    usage: { cost: 0, input_tokens: 0, output_tokens: 0 },
    cancel_requested: false,
    created_at: now,
  };
  for (const steer of late) {
    batch.add({ type: "session.message.requeued", turn_id: turn.id, message_id: (steer.payload.item as { id?: unknown }).id });
  }
  return turn;
}

/** Everything a write decides against, read under the session's row lock. */
interface Snapshot {
  session: SessionRow;
  holder: TurnRow | null;
  queued: TurnRow[];
  waiting: PendingRow[];
  duplicates: string[];
  /** Steers stored after the sequence the caller named, for `releaseTurn`. */
  steers: EventRow[];
  /** The participant the caller named, removed or not, for the participant writes. */
  participant: { left_sequence: number | null } | null;
  /** The latest compaction's sequence, read only when the caller asked (`AppendInput.ifLatestCompaction`). */
  latest_compaction?: number | null;
  now: number;
}

/**
 * The Postgres store. Each guarantee is one transaction that starts by
 * locking the session's row, so writes to one session are serial and writes
 * to different sessions never wait on each other.
 */
export function postgresStore(connection: string | Db, options: PostgresStoreOptions = {}): SessionStore {
  const db = typeof connection === "string" ? openPostgres(connection, options.connections) : connection;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const clock = () => options.clock?.() ?? null;

  const lock = async (
    query: Query,
    accountId: string,
    sessionId: string,
    clientIds: string[] = [],
    steersAfter: number | null = null,
    participantId: string | null = null,
    latestCompaction = false,
  ): Promise<Snapshot | null> => {
    // The lock is its own statement. Under READ COMMITTED a statement reads
    // from a snapshot taken when it starts, so reads in the locking statement
    // would miss what the previous holder of the lock committed.
    const locked = await query(`SELECT 1 FROM rally_sessions WHERE account_id = $1 AND id = $2 FOR UPDATE`, [accountId, sessionId]);
    if (locked.length === 0) return null;
    const [row] = await query<Snapshot>(
      `SELECT row_to_json(s) AS session,
         (SELECT row_to_json(t) FROM rally_turns t WHERE t.session_id = s.id AND t.id = s.holder_turn_id) AS holder,
         (SELECT coalesce(json_agg(t ORDER BY t.message_sequence, t.created_at), '[]') FROM rally_turns t WHERE t.session_id = s.id AND t.status = 'queued') AS queued,
         (SELECT coalesce(json_agg(c ORDER BY c.emitted_at, c.id), '[]') FROM rally_pending_calls c WHERE c.session_id = s.id AND c.status = 'waiting') AS waiting,
         (SELECT coalesce(json_agg(k.client_id), '[]') FROM rally_client_events k WHERE k.session_id = s.id AND k.client_id = ANY($4::text[])) AS duplicates,
         (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.sequence), '[]') FROM rally_events e
            WHERE e.session_id = s.id AND e.sequence > $5 AND e.type = 'session.item.done' AND e.payload->'item'->>'delivery' = 'steer') AS steers,
         (SELECT json_build_object('left_sequence', p.left_sequence) FROM rally_participants p WHERE p.session_id = s.id AND p.id = $6) AS participant,
         ${latestCompaction ? `(SELECT max(e.sequence) FROM rally_events e WHERE e.session_id = s.id AND e.type = 'session.compaction') AS latest_compaction,` : ""}
         ${NOW} AS now
       FROM rally_sessions s WHERE s.account_id = $2 AND s.id = $3`,
      [clock(), accountId, sessionId, clientIds, steersAfter, participantId],
    );
    return row ?? null;
  };

  const leaseHeld = (session: SessionRow, lease: Lease) =>
    session.holder_turn_id === lease.turnId && session.lease_token === lease.token;

  /**
   * Writes what a transaction decided as one statement: a data-modifying CTE
   * for each part present, and the session's row as the main statement. One
   * round trip where each part was its own (an append that starts a turn
   * went from 8 round trips to 5: BEGIN, the lock, the read, this, COMMIT).
   *
   * Every CTE runs against the snapshot the statement started with, so none
   * sees a row a sibling inserts. That is why no statement here updates a
   * row it also inserts: a new turn is inserted with the status it ends the
   * write with (`handOver` and `cancelTurn` change the row in memory, never
   * through `turnUpdates`), and only calls already waiting are settled.
   * Writes to the same table touch disjoint rows: the credentials upserted
   * are the ones kept, and the ones deleted are the rest.
   */
  const flush = async (
    query: Query,
    sessionId: string,
    writes: {
      batch: EventBatch;
      /** Client ids of the entries this write accepted. */
      clientIds?: string[];
      newTurns?: TurnRow[];
      turnUpdates?: Map<string, Partial<TurnRow>>;
      newPending?: PendingRow[];
      pendingUpdates?: PendingUpdates;
      /** A participant joined or updated (`put`, joining at `joinedSequence`), or left (`leave`, at `leftSequence`). */
      participant?: { put: ParticipantRecord; joinedSequence: number } | { leave: string; leftSequence: number };
      /** Replaces one participant's credential entries, or the agent's shared ones (`participantId` `''`). */
      credentials?: { participantId: string; rows: CredentialRecord[]; now: number };
      /** MCP receipts settled with this write (`AppendInput.settleReceipts`), at `now`. */
      receipts?: { settles: { key: ReceiptKey; settlement: ReceiptSettlement }[]; now: number };
      session: Partial<SessionRow>;
    },
    /** Returns the session's row and its current participants as the write left them. */
    returnHead = false,
  ): Promise<HeadRow | null> => {
    const params: unknown[] = [sessionId];
    const param = (value: unknown, cast = "") => {
      params.push(value);
      return `$${params.length}${cast}`;
    };
    const json = (value: unknown) => param(JSON.stringify(value), "::jsonb");
    const ctes: string[] = [];
    const rows = writes.batch.rows;
    if (rows.length > 0) {
      ctes.push(`events AS (INSERT INTO rally_events (session_id, sequence, id, type, turn_id, payload, created_at)
        SELECT $1, r.sequence, r.id, r.type, r.turn_id, r.payload, r.created_at
        FROM jsonb_to_recordset(${json(rows)}) AS r(sequence bigint, id text, type text, turn_id text, payload jsonb, created_at bigint))`);
    }
    if (writes.clientIds?.length) {
      ctes.push(`client_ids AS (INSERT INTO rally_client_events (session_id, client_id) SELECT $1, unnest(${param(writes.clientIds, "::text[]")}))`);
    }
    if (writes.newTurns?.length) {
      ctes.push(`new_turns AS (INSERT INTO rally_turns (session_id, id, status, on_behalf_of, message_id, message_sequence, agent, usage, cancel_requested, created_at)
        SELECT $1, r.id, r.status, r.on_behalf_of, r.message_id, r.message_sequence, r.agent, r.usage, r.cancel_requested, r.created_at
        FROM jsonb_to_recordset(${json(writes.newTurns)}) AS r(id text, status text, on_behalf_of text, message_id text, message_sequence bigint, agent jsonb, usage jsonb, cancel_requested boolean, created_at bigint))`);
    }
    if (writes.turnUpdates?.size) {
      const changed = [...writes.turnUpdates].map(([id, changes]) => ({ id, ...changes }));
      ctes.push(`turn_updates AS (UPDATE rally_turns t SET
          status = coalesce(r.status, t.status),
          usage = coalesce(r.usage, t.usage),
          cancel_requested = coalesce(r.cancel_requested, t.cancel_requested)
        FROM jsonb_to_recordset(${json(changed)}) AS r(id text, status text, usage jsonb, cancel_requested boolean)
        WHERE t.session_id = $1 AND t.id = r.id)`);
    }
    if (writes.newPending?.length) {
      ctes.push(`new_pending AS (INSERT INTO rally_pending_calls (session_id, id, call_id, turn_id, name, arguments, on_behalf_of, parent_id, status, output, is_error, emitted_at)
        SELECT $1, r.id, r.call_id, r.turn_id, r.name, r.arguments, r.on_behalf_of, r.parent_id, r.status, r.output, r.is_error, r.emitted_at
        FROM jsonb_to_recordset(${json(writes.newPending)}) AS r(id text, call_id text, turn_id text, name text, arguments text, on_behalf_of text, parent_id text, status text, output jsonb, is_error boolean, emitted_at bigint))`);
    }
    if (writes.pendingUpdates?.size) {
      ctes.push(`pending_updates AS (UPDATE rally_pending_calls c SET
          status = r.status,
          output = coalesce(r.output, c.output),
          is_error = coalesce(r.is_error, c.is_error)
        FROM jsonb_to_recordset(${json([...writes.pendingUpdates.values()])}) AS r(id text, status text, output jsonb, is_error boolean)
        WHERE c.session_id = $1 AND c.id = r.id)`);
    }
    if (writes.receipts?.settles.length) {
      const settled = writes.receipts.settles.map(({ key, settlement }) => ({ turn_id: key.turnId, key: key.key, status: settlement.status, result: settlement.result ?? null }));
      ctes.push(`receipts AS (UPDATE rally_tool_receipts r SET status = x.status, result = x.result, settled_at = ${param(writes.receipts.now)}
        FROM jsonb_to_recordset(${json(settled)}) AS x(turn_id text, key text, status text, result jsonb)
        WHERE r.session_id = $1 AND r.turn_id = x.turn_id AND r.key = x.key)`);
    }
    const participant = writes.participant;
    if (participant && "put" in participant) {
      const { put } = participant;
      ctes.push(`participant AS (INSERT INTO rally_participants (session_id, id, name, instructions, tools, metadata, joined_sequence, left_sequence)
        VALUES ($1, ${param(put.id)}, ${param(put.name)}, ${param(put.instructions)}, ${json(put.tools)}, ${json(put.metadata)}, ${param(participant.joinedSequence)}, NULL)
        ON CONFLICT (session_id, id) DO UPDATE SET name = excluded.name, instructions = excluded.instructions,
          tools = excluded.tools, metadata = excluded.metadata, left_sequence = NULL,
          joined_sequence = CASE WHEN rally_participants.left_sequence IS NULL THEN rally_participants.joined_sequence ELSE excluded.joined_sequence END)`);
    } else if (participant) {
      ctes.push(`participant AS (UPDATE rally_participants SET left_sequence = ${param(participant.leftSequence)}
        WHERE session_id = $1 AND id = ${param(participant.leave)} AND left_sequence IS NULL)`);
    }
    const credentials = writes.credentials;
    if (credentials) {
      const owner = param(credentials.participantId);
      if (credentials.rows.length > 0) {
        ctes.push(`credentials_put AS (INSERT INTO rally_credentials (session_id, participant_id, server_label, server_url, ciphertext, tool_list, updated_at)
          SELECT $1, ${owner}, r.server_label, r.server_url, r.ciphertext, r.tool_list, ${param(credentials.now)}
          FROM jsonb_to_recordset(${json(credentials.rows.map(credentialRow))}) AS r(server_label text, server_url text, ciphertext text, tool_list jsonb)
          ON CONFLICT (session_id, participant_id, server_label) DO UPDATE SET server_url = excluded.server_url,
            ciphertext = excluded.ciphertext, tool_list = excluded.tool_list, updated_at = excluded.updated_at)`);
      }
      ctes.push(`credentials_drop AS (DELETE FROM rally_credentials WHERE session_id = $1 AND participant_id = ${owner}
        AND NOT (server_label = ANY(${param(credentials.rows.map((row) => row.serverLabel), "::text[]")})))`);
    }
    const session = { ...writes.session, last_sequence: writes.batch.sequence };
    const assignments = (Object.keys(session) as (keyof SessionRow)[]).map((column) => {
      const value = session[column];
      return `${column} = ${value !== null && typeof value === "object" ? json(value) : param(value)}`;
    });
    // The participants read the statement's snapshot: no CTE here changes
    // one when a head is asked for (`update`), and the lock keeps every other
    // participant write out until this transaction commits.
    const [head] = await query<HeadRow>(
      `${ctes.length > 0 ? `WITH ${ctes.join(",\n")}\n` : ""}UPDATE rally_sessions s SET ${assignments.join(", ")} WHERE s.id = $1
       ${returnHead ? `RETURNING row_to_json(s) AS session, ${PARTICIPANTS_JSON} AS participants` : ""}`,
      params,
    );
    return head ?? null;
  };

  /**
   * The session's status from who holds it, and the status event when it
   * changed. A waiting holder lists every call it waits on.
   */
  const settleStatus = (
    batch: EventBatch,
    previous: SessionRow["status"],
    holder: TurnRow | null,
    waiting: PendingRow[],
    budgetReached: boolean,
  ): SessionRow["status"] => {
    const status: SessionRow["status"] = holder
      ? holder.status === "requires_action" ? "requires_action" : "in_progress"
      : budgetReached ? "budget_reached" : "idle";
    if (status === "requires_action") {
      const calls = waiting.filter((call) => call.turn_id === holder?.id);
      batch.add({
        type: "session.requires_action",
        turn_id: holder?.id ?? null,
        call_ids: calls.map((call) => ({ call_id: call.call_id, expires_at: Math.floor((call.emitted_at + FUNCTION_RESULT_WAIT_MS) / 1000) })),
      });
    } else if (status !== previous) {
      batch.add({ type: `session.${status}`, turn_id: null });
    }
    return status;
  };

  /** Gives a turn the session under a new lease token. A queued turn announces its start. */
  const grant = (batch: EventBatch, turn: TurnRow): Lease => {
    if (turn.status === "queued") {
      batch.add({ type: "session.turn.created", turn_id: turn.id, on_behalf_of: turn.on_behalf_of, message_id: turn.message_id });
    }
    turn.status = "in_progress";
    return { turnId: turn.id, token: mintId("lease") };
  };

  /**
   * Hands a free session to the oldest queued turn: takes it off `queued`,
   * marks it running, and returns its lease with the session columns that
   * record it. The one rule every write that can free a session follows.
   */
  const handOver = (
    batch: EventBatch,
    queued: TurnRow[],
    turnUpdates: Map<string, Partial<TurnRow>>,
    now: number,
    inserted: readonly TurnRow[] = [],
  ): { turn: TurnRow; lease: Lease; columns: Partial<SessionRow> } | null => {
    if (queued.length === 0) return null;
    queued.sort(byQueue);
    const turn = queued.shift()!;
    const lease = grant(batch, turn);
    if (!inserted.includes(turn)) turnUpdates.set(turn.id, { ...turnUpdates.get(turn.id), status: "in_progress" });
    return { turn, lease, columns: { holder_turn_id: lease.turnId, lease_token: lease.token, lease_expires_at: now + leaseMs } };
  };

  return {
    async create(input: NewSession): Promise<CreatedSession> {
      // One statement, so it commits as one: the clock is read once (`n`),
      // and the roster, credentials and events reference a session row the
      // same statement inserts, which their foreign keys check at its end.
      const batch = new EventBatch(0, 0);
      for (const item of input.items) {
        batch.add({ type: "session.item.done", turn_id: null, item: { ...item, imported: true } });
      }
      const [row] = await db.run((query) =>
        query<{ created_at: number }>(
          `WITH n AS (SELECT ${NOW} AS now),
           s AS (INSERT INTO rally_sessions (id, account_id, status, agent, budget_limit_micro, metadata, last_sequence, created_at)
             SELECT $2, $3, 'idle', $4::jsonb, $5, $6::jsonb, $7, n.now FROM n RETURNING created_at),
           p AS (INSERT INTO rally_participants (session_id, id, name, instructions, tools, metadata, joined_sequence)
             SELECT $2, r.id, r.name, r.instructions, r.tools, r.metadata, 0
             FROM jsonb_to_recordset($8::jsonb) AS r(id text, name text, instructions text, tools jsonb, metadata jsonb)),
           k AS (INSERT INTO rally_credentials (session_id, participant_id, server_label, server_url, ciphertext, tool_list, updated_at)
             SELECT $2, r.participant_id, r.server_label, r.server_url, r.ciphertext, r.tool_list, n.now
             FROM n, jsonb_to_recordset($9::jsonb) AS r(participant_id text, server_label text, server_url text, ciphertext text, tool_list jsonb)),
           e AS (INSERT INTO rally_events (session_id, sequence, id, type, turn_id, payload, created_at)
             SELECT $2, r.sequence, r.id, r.type, r.turn_id, r.payload, n.now
             FROM n, jsonb_to_recordset($10::jsonb) AS r(sequence bigint, id text, type text, turn_id text, payload jsonb))
           SELECT created_at FROM s`,
          [
            clock(),
            input.id,
            input.accountId,
            JSON.stringify(input.agent),
            input.budgetLimitMicro,
            JSON.stringify(input.metadata),
            batch.sequence,
            JSON.stringify(input.participants),
            JSON.stringify(input.credentials.map((credential) => ({ participant_id: credential.participantId ?? SHARED, ...credentialRow(credential) }))),
            JSON.stringify(batch.rows),
          ],
        ),
      );
      return { createdAt: row!.created_at, lastSequence: batch.sequence };
    },

    async load(accountId, sessionId, clientIds = []) {
      const [row] = await db.run((query) =>
        query<{
          session: SessionRow | null;
          participants: ParticipantRecord[];
          credentials: { participant_id: string; server_label: string; server_url: string; tool_list: unknown[] | null }[];
          compaction: EventRow | null;
          items: EventRow[];
          holder: TurnRow | null;
          queued: TurnRow[];
          started: Record<string, number>;
          pending: PendingRow[];
          receipts: { turn_id: string; key: string; kind: "mcp"; call_id: string; name: string; status: ReceiptRecord["status"]; result: unknown }[];
          stored: string[];
          now: number;
        }>(
          // The latest compaction is one row from its partial index, read
          // once (MATERIALIZED); the items are a range of the primary key
          // from its `from_sequence`. Reading every compaction to find the
          // latest, and every event to filter, cost a compacted session of
          // 20,000 events 60 ms where this costs 1.4 (measured, 2026-12-17).
          `WITH s AS (SELECT * FROM rally_sessions WHERE account_id = $2 AND id = $3),
           cmp AS MATERIALIZED (
             SELECT e.sequence, e.id, e.type, e.turn_id, e.payload, e.created_at FROM rally_events e JOIN s ON e.session_id = s.id
             WHERE e.type = 'session.compaction' ORDER BY e.sequence DESC LIMIT 1)
           SELECT
             row_to_json(s) AS session,
             ${PARTICIPANTS_JSON} AS participants,
             (SELECT coalesce(json_agg(json_build_object('participant_id', k.participant_id, 'server_label', k.server_label, 'server_url', k.server_url, 'tool_list', k.tool_list)), '[]')
                FROM rally_credentials k WHERE k.session_id = s.id) AS credentials,
             (SELECT ${EVENT_JSON} FROM cmp e) AS compaction,
             (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.sequence), '[]') FROM rally_events e
                WHERE e.session_id = s.id AND e.type IN ('session.item.done', 'session.turn.created', 'session.message.requeued')
                  AND e.sequence >= coalesce((SELECT coalesce((cmp.payload->>'from_sequence')::bigint, cmp.sequence) FROM cmp), 0)) AS items,
             (SELECT coalesce(json_object_agg(t.id, t.message_sequence), '{}') FROM rally_events e JOIN rally_turns t ON t.session_id = e.session_id AND t.id = e.turn_id
                WHERE e.session_id = s.id AND e.type = 'session.turn.created'
                  AND e.sequence >= coalesce((SELECT coalesce((cmp.payload->>'from_sequence')::bigint, cmp.sequence) FROM cmp), 0)) AS started,
             (SELECT row_to_json(t) FROM rally_turns t WHERE t.session_id = s.id AND t.id = s.holder_turn_id) AS holder,
             (SELECT coalesce(json_agg(t ORDER BY t.message_sequence, t.created_at), '[]') FROM rally_turns t WHERE t.session_id = s.id AND t.status = 'queued') AS queued,
             (SELECT coalesce(json_agg(pc ORDER BY pc.emitted_at, pc.id), '[]') FROM rally_pending_calls pc
                WHERE pc.session_id = s.id AND (pc.status = 'waiting' OR pc.turn_id = s.holder_turn_id)) AS pending,
             (SELECT coalesce(json_agg(r ORDER BY r.created_at, r.key), '[]') FROM rally_tool_receipts r WHERE r.session_id = s.id AND r.turn_id = s.holder_turn_id) AS receipts,
             (SELECT coalesce(json_agg(k.client_id), '[]') FROM rally_client_events k WHERE k.session_id = s.id AND k.client_id = ANY($4::text[])) AS stored,
             ${NOW} AS now
           FROM (SELECT 1) AS one LEFT JOIN s ON true`,
          [clock(), accountId, sessionId, clientIds],
        ),
      );
      if (!row?.session) return null;
      const item = (event: EventRow) => ({
        ...(event.payload.item as Record<string, unknown>),
        ...(event.type === "session.compaction" ? { type: "compaction" } : {}),
        sequence: event.sequence,
        turn_id: event.turn_id,
      });
      const loaded: LoadedSession = {
        session: toSession(row.session),
        participants: row.participants,
        credentials: row.credentials.map((credential) => ({
          participantId: credential.participant_id === SHARED ? null : credential.participant_id,
          serverLabel: credential.server_label,
          serverUrl: credential.server_url,
          toolList: credential.tool_list,
        })),
        // The compaction's summary first, then the items from its `from_sequence` on (guarantee 13).
        items: [...(row.compaction ? [item(row.compaction)] : []), ...row.items.filter((event) => event.type === "session.item.done").map(item)] as LoadedSession["items"],
        turnStarts: row.items.filter((event) => event.type === "session.turn.created").map((event) => ({ turnId: String(event.turn_id), sequence: event.sequence, messageId: typeof event.payload.message_id === "string" ? event.payload.message_id : null, messageSequence: row.started[String(event.turn_id)]! })),
        requeued: row.items.filter((event) => event.type === "session.message.requeued").map((event) => ({ messageId: String(event.payload.message_id), turnId: String(event.turn_id) })),
        holder: row.holder ? toTurn(row.holder) : null,
        queued: row.queued.map(toTurn),
        pendingCalls: row.pending.map(toPending),
        receipts: row.receipts.map((receipt) => ({
          turnId: receipt.turn_id,
          key: receipt.key,
          kind: receipt.kind,
          callId: receipt.call_id,
          name: receipt.name,
          status: receipt.status,
          result: receipt.result,
        })),
        storedClientIds: row.stored,
        now: row.now,
      };
      return loaded;
    },

    async loadHead(accountId, sessionId) {
      const [row] = await db.run((query) =>
        query<HeadRow>(`SELECT row_to_json(s) AS session, ${PARTICIPANTS_JSON} AS participants FROM rally_sessions s WHERE s.account_id = $1 AND s.id = $2`, [accountId, sessionId]),
      );
      return row ? toHead(row) : null;
    },

    async append(accountId, sessionId, input: AppendInput): Promise<AppendResult> {
      const clientIds = input.entries.map((entry) => entry.clientId).filter((id): id is string => typeof id === "string");
      return db.transaction(async (query) => {
        const snapshot = await lock(query, accountId, sessionId, clientIds, null, null, input.ifLatestCompaction !== undefined);
        const refused = () => ({
          written: false,
          events: [],
          duplicates: [],
          granted: null,
          usageTotalMicro: snapshot?.session.usage_cost_micro ?? 0,
          budgetLimitMicro: snapshot?.session.budget_limit_micro ?? null,
        });
        if (!snapshot || (input.lease && !leaseHeld(snapshot.session, input.lease))) return refused();
        // Read under the lock, so a compaction written meanwhile is seen. Only a compaction asks.
        if (input.ifLatestCompaction !== undefined && (snapshot.latest_compaction == null ? null : Number(snapshot.latest_compaction)) !== input.ifLatestCompaction) return refused();
        const { session, now } = snapshot;
        let holder = snapshot.holder;
        const queued = [...snapshot.queued];
        let waiting = [...snapshot.waiting];
        const batch = new EventBatch(session.last_sequence, now);
        const turnUpdates = new Map<string, Partial<TurnRow>>();
        const pendingUpdates: PendingUpdates = new Map();
        const newTurns: TurnRow[] = [];
        const newPending: PendingRow[] = [];
        const sessionChanges: Partial<SessionRow> = {};
        const sessionLease = { holder_turn_id: session.holder_turn_id, lease_token: session.lease_token, lease_expires_at: session.lease_expires_at };
        const created: TurnRow[] = [];

        // Repair: what time settled since the caller's read, checked again under the lock.
        const interrupt = input.repair?.interruptTurnId;
        if (interrupt && holder?.id === interrupt && holder.status === "in_progress" && (session.lease_expires_at ?? 0) <= now) {
          // Steers after the turn's recorded read-through, not after its last
          // event: a turn writes events without reading the steers stored before them.
          const [repaired] = await query<{ unknown: string[]; steers: EventRow[] }>(
            `WITH marked AS (
               UPDATE rally_tool_receipts SET status = 'unknown', settled_at = $3
               WHERE session_id = $1 AND turn_id = $2 AND status = 'started' RETURNING call_id)
             SELECT (SELECT coalesce(json_agg(call_id), '[]') FROM marked) AS unknown,
               (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.sequence), '[]') FROM rally_events e
                  WHERE e.session_id = $1 AND e.type = 'session.item.done' AND e.payload->'item'->>'delivery' = 'steer'
                    AND e.sequence > $4) AS steers`,
            [sessionId, interrupt, now, session.lease_read_through],
          );
          turnUpdates.set(holder.id, { status: "interrupted" });
          batch.add({ type: "session.turn.interrupted", turn_id: holder.id, usage: holder.usage, call_ids: repaired!.unknown });
          // A steer that joined the turn after its last read, when the request
          // running it was already gone, was never read: it is queued as its
          // own turn, as a release queues one (unless the turn was cancelled).
          const requeued = holder.cancel_requested ? null : requeueSteers(batch, repaired!.steers, holder.on_behalf_of, session.agent, now);
          if (requeued) {
            newTurns.push(requeued);
            queued.push(requeued);
            created.push(requeued);
          }
          holder = null;
          Object.assign(sessionLease, { holder_turn_id: null, lease_token: null, lease_expires_at: null });
        }
        // An overtime call's output follows the request's own events: "its own events come first".
        const overtimeEvents: NewEvent[] = [];
        for (const overtime of input.repair?.overtimeCalls ?? []) {
          const call = waiting.find((candidate) => candidate.call_id === overtime.callId);
          if (!call) continue;
          waiting = waiting.filter((candidate) => candidate !== call);
          settleCall(pendingUpdates, call, { status: "overtime" });
          overtimeEvents.push(callOutput(call, overtime.output));
        }

        const duplicates: string[] = [];
        const seen = new Set(snapshot.duplicates);
        const cancelTurn = (turnId: string) => {
          if (holder?.id === turnId) {
            if (holder.status === "in_progress") {
              turnUpdates.set(turnId, { ...turnUpdates.get(turnId), cancel_requested: true });
              return;
            }
            turnUpdates.set(turnId, { status: "cancelled" });
            answerCancelled(batch, pendingUpdates, waiting.filter((candidate) => candidate.turn_id === turnId));
            waiting = waiting.filter((candidate) => candidate.turn_id !== turnId);
            batch.add({ type: "session.turn.cancelled", turn_id: turnId, usage: holder.usage });
            holder = null;
            Object.assign(sessionLease, { holder_turn_id: null, lease_token: null, lease_expires_at: null });
            return;
          }
          const index = queued.findIndex((turn) => turn.id === turnId);
          if (index === -1) return;
          const [turn] = queued.splice(index, 1);
          if (newTurns.includes(turn!)) turn!.status = "cancelled";
          else turnUpdates.set(turnId, { status: "cancelled" });
          batch.add({ type: "session.turn.cancelled", turn_id: turnId, usage: turn!.usage });
        };

        const accepted: string[] = [];
        for (const entry of input.entries) {
          if (entry.clientId !== undefined) {
            if (seen.has(entry.clientId)) {
              duplicates.push(entry.clientId);
              continue;
            }
            seen.add(entry.clientId);
            accepted.push(entry.clientId);
          }
          if (entry.answer) {
            const call = waiting.find((candidate) => candidate.call_id === entry.answer!.callId);
            if (!call) {
              batch.add({ type: "session.tool_result.rejected", turn_id: null, call_id: entry.answer.callId, reason: "not_waiting" });
              continue;
            }
            waiting = waiting.filter((candidate) => candidate !== call);
            settleCall(pendingUpdates, call, { status: "answered", output: entry.answer.output, is_error: entry.answer.isError });
          }
          if (entry.cancel) {
            // Resolved here, under the lock: the holder the caller read may have changed since.
            const target = entry.cancel.turnId ?? holder?.id;
            if (target) cancelTurn(target);
          }
          // A steer joins the running turn only if, under the lock, that turn
          // is running for its author and not cancelled, by an earlier write or
          // an earlier entry of this one; otherwise it is queued as its own
          // turn. A cancelled turn queues no steer at its release.
          const steers = entry.steer !== undefined && holder?.status === "in_progress" && holder.on_behalf_of === entry.steer.author
            && !holder.cancel_requested && !turnUpdates.get(holder.id)?.cancel_requested;
          const events = steers ? entry.steer!.events : entry.events;
          const newTurn = steers ? undefined : entry.turn;
          let first: number | null = null;
          for (const event of events) {
            const sequence = batch.add(event);
            first ??= sequence;
          }
          if (newTurn) {
            const turn: TurnRow = {
              id: newTurn.id,
              status: "queued",
              on_behalf_of: newTurn.onBehalfOf,
              message_id: newTurn.messageId,
              message_sequence: first ?? batch.sequence,
              agent: newTurn.agent,
              usage: { cost: 0, input_tokens: 0, output_tokens: 0 },
              cancel_requested: false,
              created_at: now,
            };
            newTurns.push(turn);
            queued.push(turn);
            created.push(turn);
          }
          for (const call of entry.pendingCalls ?? []) {
            newPending.push({
              id: call.id,
              call_id: call.callId,
              turn_id: call.turnId,
              name: call.name,
              arguments: call.arguments,
              on_behalf_of: call.onBehalfOf,
              parent_id: call.parentId,
              status: "waiting",
              output: null,
              is_error: false,
              emitted_at: now,
            });
          }
        }

        for (const event of overtimeEvents) batch.add(event);

        // Hand the session to whichever turn is next (design step 4).
        Object.assign(sessionChanges, addCost(session, input.addCost));
        let granted: Lease | null = null;
        if (input.schedule) {
          if (holder?.status === "requires_action" && !waiting.some((call) => call.turn_id === holder!.id)) {
            granted = grant(batch, holder);
            turnUpdates.set(holder.id, { ...turnUpdates.get(holder.id), status: "in_progress" });
          } else if (!holder && !atBudget(session, sessionChanges.usage_cost_micro)) {
            const next = handOver(batch, queued, turnUpdates, now, newTurns);
            if (next) {
              granted = next.lease;
              holder = next.turn;
            }
          }
          if (granted) {
            Object.assign(sessionLease, { holder_turn_id: granted.turnId, lease_token: granted.token, lease_expires_at: now + leaseMs });
          }
        }
        for (const turn of created) {
          if (turn.status === "queued") batch.add(queuedEvent(turn, holder, queued));
        }

        // A free session's status follows its budget whatever spent it: a
        // decision's cost, a lease-less cost, or an interrupt (design step 4).
        // So a write that leaves no holder always settles the status; one
        // that leaves a holder settles it when the holder or its state moved.
        const statusChanged = !holder || holder.id !== session.holder_turn_id || holder.status !== snapshot.holder?.status;
        if (statusChanged || granted) {
          sessionChanges.status = settleStatus(batch, session.status, holder, [...waiting, ...newPending], atBudget(session, sessionChanges.usage_cost_micro));
        }
        Object.assign(sessionChanges, sessionLease);
        // A turn granted here will have read everything this write stored.
        if (granted) sessionChanges.lease_read_through = batch.sequence;
        await flush(query, sessionId, {
          batch,
          clientIds: accepted,
          newTurns,
          turnUpdates,
          newPending,
          pendingUpdates,
          ...(input.settleReceipts?.length ? { receipts: { settles: input.settleReceipts, now } } : {}),
          session: sessionChanges,
        });
        return {
          written: true,
          events: batch.events,
          duplicates,
          granted,
          usageTotalMicro: sessionChanges.usage_cost_micro ?? session.usage_cost_micro,
          budgetLimitMicro: session.budget_limit_micro,
        };
      });
    },

    async renewTurn(accountId, sessionId, lease, afterSequence, readThrough = afterSequence): Promise<RenewResult> {
      return db.run(async (query) => {
        // Two statements, as `lock` is two: the update waits for a write that
        // holds the row (a cancel, a steer), and a read in the same statement
        // would see the snapshot taken before that write committed. The
        // update records the turn's read-through for an interrupt repair, and
        // returns the limit as it stands after any write it waited on.
        const [renewed] = await query<{ budget_limit_micro: number | null }>(
          `UPDATE rally_sessions SET lease_expires_at = ${NOW} + $6, lease_read_through = $7
           WHERE account_id = $2 AND id = $3 AND holder_turn_id = $4 AND lease_token = $5 RETURNING budget_limit_micro`,
          [clock(), accountId, sessionId, lease.turnId, lease.token, leaseMs, readThrough],
        );
        if (!renewed) return { held: false, cancelRequested: false, events: [], budgetLimitMicro: null };
        const [row] = await query<{ cancel: boolean; events: EventRow[] }>(
          `SELECT coalesce((SELECT cancel_requested FROM rally_turns WHERE session_id = $1 AND id = $2), false) AS cancel,
             (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.sequence), '[]') FROM rally_events e
                WHERE e.session_id = $1 AND e.sequence > $3 AND e.type <> 'session.compaction') AS events`,
          [sessionId, lease.turnId, afterSequence],
        );
        return { held: true, cancelRequested: row?.cancel ?? false, events: (row?.events ?? []).map(toEvent), budgetLimitMicro: renewed.budget_limit_micro };
      });
    },

    async releaseTurn(accountId, sessionId, lease, input: ReleaseInput): Promise<ReleaseResult> {
      return db.transaction(async (query) => {
        const snapshot = await lock(query, accountId, sessionId, [], input.readThrough);
        if (!snapshot || !leaseHeld(snapshot.session, lease) || !snapshot.holder) {
          return { released: false, events: [], next: null };
        }
        const { session, now } = snapshot;
        const batch = new EventBatch(session.last_sequence, now);
        let holder: TurnRow | null = snapshot.holder;
        const acting = holder.on_behalf_of;
        const queued = [...snapshot.queued];
        const turnUpdates = new Map<string, Partial<TurnRow>>();
        const newPending: PendingRow[] = [];
        const newTurns: TurnRow[] = [];
        for (const event of input.events) batch.add(event);
        const sessionChanges: Partial<SessionRow> = addCost(session, input.addCost);
        // A cancel the turn never read, recorded while it ran: a turn about
        // to wait on the developer is settled cancelled instead, and each call
        // it handed out is answered as cancelled in the same write.
        const cancelled = input.waiting !== undefined && holder.cancel_requested;
        for (const call of input.waiting?.pendingCalls ?? []) {
          const row: PendingRow = {
            id: call.id,
            call_id: call.callId,
            turn_id: call.turnId,
            name: call.name,
            arguments: call.arguments,
            on_behalf_of: call.onBehalfOf,
            parent_id: call.parentId,
            status: cancelled ? "cancelled" : "waiting",
            output: cancelled ? TURN_CANCELLED_OUTPUT : null,
            is_error: cancelled,
            emitted_at: now,
          };
          newPending.push(row);
          if (cancelled) batch.add(callOutput(row, TURN_CANCELLED_OUTPUT));
        }
        // Decided from the usage and the limit as they are under the lock, not
        // from the turn: its view of the limit can be older than an update
        // that raised or lowered it mid-turn.
        const budgetReached = atBudget(session, sessionChanges.usage_cost_micro);
        let next: Lease | null = null;
        if (input.waiting && !cancelled) {
          holder.status = "requires_action";
          turnUpdates.set(holder.id, { status: "requires_action", usage: input.usage });
          Object.assign(sessionChanges, { lease_token: null, lease_expires_at: null });
        } else {
          turnUpdates.set(holder.id, { status: cancelled ? "cancelled" : input.status, usage: input.usage });
          if (cancelled) batch.add({ type: "session.turn.cancelled", turn_id: holder.id, usage: { ...input.usage, participant: acting } });
          const stopped = cancelled || holder.cancel_requested || input.status === "cancelled";
          holder = null;
          Object.assign(sessionChanges, { holder_turn_id: null, lease_token: null, lease_expires_at: null });
          // A steer stored after the turn's last read joined nothing: it gets
          // a turn of its own, queued in its place, rather than no answer.
          // Not when the turn was cancelled: a cancel, or its author leaving,
          // stops what they asked for, steer included.
          const requeued = stopped ? null : requeueSteers(batch, snapshot.steers, acting, session.agent, now);
          if (requeued) {
            newTurns.push(requeued);
            queued.push(requeued);
          }
          const handed = budgetReached || input.holdQueue ? null : handOver(batch, queued, turnUpdates, now, newTurns);
          if (handed) {
            next = handed.lease;
            holder = handed.turn;
            Object.assign(sessionChanges, handed.columns);
          }
          for (const turn of newTurns) {
            if (turn.status === "queued") batch.add(queuedEvent(turn, holder, queued));
          }
        }
        sessionChanges.status = settleStatus(batch, session.status, holder, [...snapshot.waiting, ...newPending], budgetReached);
        if (next) sessionChanges.lease_read_through = batch.sequence;
        await flush(query, sessionId, { batch, turnUpdates, newTurns, newPending, session: sessionChanges });
        return { released: true, events: batch.events, next };
      });
    },

    async listEvents(accountId, sessionId, after, limit) {
      const [row] = await db.run((query) =>
        query<{ found: boolean; events: EventRow[] }>(
          `SELECT EXISTS (SELECT 1 FROM rally_sessions WHERE account_id = $1 AND id = $2) AS found,
             (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.sequence), '[]') FROM (
                SELECT * FROM rally_events
                WHERE session_id = $2 AND sequence > $3 AND type <> 'session.compaction'
                  AND EXISTS (SELECT 1 FROM rally_sessions WHERE account_id = $1 AND id = $2)
                ORDER BY sequence LIMIT $4) e) AS events`,
          [accountId, sessionId, after, limit],
        ),
      );
      if (!row?.found) return null;
      return row.events.map(toEvent);
    },

    async update(accountId, sessionId, changes: SessionChanges): Promise<SessionUpdate | null> {
      return db.transaction(async (query) => {
        const snapshot = await lock(query, accountId, sessionId);
        if (!snapshot) return null;
        const { session, now } = snapshot;
        const batch = new EventBatch(session.last_sequence, now);
        const sessionChanges: Partial<SessionRow> = {};
        if (changes.agent) sessionChanges.agent = changes.agent;
        if (changes.metadata) sessionChanges.metadata = changes.metadata;
        // A new limit decides alone whether the session is at its budget: a
        // raised one frees it, a lowered one at or under its usage marks it.
        const limit = changes.budgetLimitMicro !== undefined ? changes.budgetLimitMicro : session.budget_limit_micro;
        const atLimit = limit !== null && session.usage_cost_micro >= limit;
        const budgetReached = atLimit || (changes.budgetLimitMicro === undefined && session.status === "budget_reached");
        if (changes.budgetLimitMicro !== undefined) sessionChanges.budget_limit_micro = changes.budgetLimitMicro;
        // A raised budget frees the session: the queue it held moves now, not at the next message.
        const turnUpdates = new Map<string, Partial<TurnRow>>();
        const handed = snapshot.holder || budgetReached ? null : handOver(batch, [...snapshot.queued], turnUpdates, now);
        if (handed) Object.assign(sessionChanges, handed.columns);
        if (handed || (!snapshot.holder && budgetReached !== (session.status === "budget_reached"))) {
          sessionChanges.status = settleStatus(batch, session.status, handed?.turn ?? snapshot.holder, snapshot.waiting, budgetReached);
        }
        if (handed) sessionChanges.lease_read_through = batch.sequence;
        const head = await flush(query, sessionId, {
          batch,
          turnUpdates,
          ...(changes.credentials ? { credentials: { participantId: SHARED, rows: changes.credentials, now } } : {}),
          session: sessionChanges,
        }, true);
        return { events: batch.events, granted: handed?.lease ?? null, head: toHead(head!) };
      });
    },

    async delete(accountId, sessionId) {
      const rows = await db.run((query) =>
        query(`DELETE FROM rally_sessions WHERE account_id = $1 AND id = $2 RETURNING id`, [accountId, sessionId]),
      );
      return rows.length > 0;
    },

    async putParticipant(accountId, sessionId, participant: ParticipantRecord, credentials: CredentialRecord[]) {
      return db.transaction(async (query) => {
        const snapshot = await lock(query, accountId, sessionId, [], null, participant.id);
        if (!snapshot) return null;
        const { session, now } = snapshot;
        const batch = new EventBatch(session.last_sequence, now);
        const joining = !snapshot.participant || snapshot.participant.left_sequence !== null;
        batch.add({ type: joining ? "session.participant.joined" : "session.participant.updated", turn_id: null, participant });
        await flush(query, sessionId, {
          batch,
          participant: { put: participant, joinedSequence: session.last_sequence + 1 },
          credentials: { participantId: participant.id, rows: credentials, now },
          session: {},
        });
        return batch.events;
      });
    },

    async removeParticipant(accountId, sessionId, participantId) {
      return db.transaction(async (query) => {
        const snapshot = await lock(query, accountId, sessionId, [], null, participantId);
        if (!snapshot || !snapshot.participant || snapshot.participant.left_sequence !== null) return null;
        const { session, now } = snapshot;
        const batch = new EventBatch(session.last_sequence, now);
        batch.add({ type: "session.participant.left", turn_id: null, participant: { id: participantId } });
        const turnUpdates = new Map<string, Partial<TurnRow>>();
        const pendingUpdates: PendingUpdates = new Map();
        const sessionChanges: Partial<SessionRow> = {};
        let holder = snapshot.holder;
        if (holder?.on_behalf_of === participantId) {
          if (holder.status === "in_progress") {
            turnUpdates.set(holder.id, { cancel_requested: true });
          } else {
            turnUpdates.set(holder.id, { status: "cancelled" });
            answerCancelled(batch, pendingUpdates, snapshot.waiting.filter((candidate) => candidate.turn_id === holder!.id));
            batch.add({ type: "session.turn.cancelled", turn_id: holder.id, usage: holder.usage });
            holder = null;
            Object.assign(sessionChanges, { holder_turn_id: null, lease_token: null, lease_expires_at: null });
          }
        }
        const queued: TurnRow[] = [];
        for (const turn of snapshot.queued) {
          if (turn.on_behalf_of !== participantId) {
            queued.push(turn);
            continue;
          }
          turnUpdates.set(turn.id, { status: "cancelled" });
          batch.add({ type: "session.turn.cancelled", turn_id: turn.id, usage: turn.usage });
        }
        // The cancelled holder freed the session: the next person's queued turn starts now.
        const budgetReached = atBudget(session);
        const handed = holder || budgetReached ? null : handOver(batch, queued, turnUpdates, now);
        if (handed) {
          holder = handed.turn;
          Object.assign(sessionChanges, handed.columns);
        }
        if (holder !== snapshot.holder || (!holder && session.status !== (budgetReached ? "budget_reached" : "idle"))) {
          sessionChanges.status = settleStatus(batch, session.status, holder, [], budgetReached);
        }
        if (handed) sessionChanges.lease_read_through = batch.sequence;
        await flush(query, sessionId, {
          batch,
          turnUpdates,
          pendingUpdates,
          participant: { leave: participantId, leftSequence: session.last_sequence + 1 },
          credentials: { participantId, rows: [], now },
          session: sessionChanges,
        });
        return { events: batch.events, granted: handed?.lease ?? null };
      });
    },

    async getCredential(accountId, sessionId, participantId, serverLabel) {
      const [row] = await db.run((query) =>
        query<{ server_url: string; ciphertext: string | null; tool_list: unknown[] | null }>(
          `SELECT k.server_url, k.ciphertext, k.tool_list FROM rally_credentials k
           JOIN rally_sessions s ON s.id = k.session_id AND s.account_id = $1
           WHERE k.session_id = $2 AND k.participant_id = $3 AND k.server_label = $4`,
          [accountId, sessionId, participantId ?? SHARED, serverLabel],
        ),
      );
      if (!row) return null;
      return { participantId, serverLabel, serverUrl: row.server_url, ciphertext: row.ciphertext, toolList: row.tool_list };
    },

    async putToolList(accountId, sessionId, participantId, serverLabel, tools) {
      await db.run((query) =>
        query(
          `UPDATE rally_credentials k SET tool_list = $5::jsonb FROM rally_sessions s
           WHERE s.id = k.session_id AND s.account_id = $1 AND k.session_id = $2 AND k.participant_id = $3 AND k.server_label = $4`,
          [accountId, sessionId, participantId ?? SHARED, serverLabel, JSON.stringify(tools)],
        ),
      );
    },

    async startReceipt(accountId, sessionId, lease, receipt: ReceiptStart) {
      if (receipt.turnId !== lease.turnId) return false;
      // One statement. The lease is checked on the session's row taken FOR
      // SHARE, which waits for any write that holds the row, such as an
      // interrupt marking this turn's receipts `unknown`. Postgres then checks
      // the row's latest version against the lease again (READ COMMITTED
      // re-evaluates a locked row's WHERE after the wait), so a lease the
      // write took away yields no row and the insert writes nothing. FOR
      // SHARE, not FOR UPDATE: a program's calls made together share the
      // lock and do not wait on one another.
      const rows = await db.run((query) =>
        query(
          `WITH held AS (
             SELECT 1 FROM rally_sessions WHERE account_id = $2 AND id = $3 AND holder_turn_id = $4 AND lease_token = $5 FOR SHARE)
           INSERT INTO rally_tool_receipts (session_id, turn_id, key, kind, call_id, name, status, created_at)
           SELECT $3, $4, $6, $7, $8, $9, 'started', ${NOW} FROM held
           ON CONFLICT DO NOTHING RETURNING key`,
          [clock(), accountId, sessionId, lease.turnId, lease.token, receipt.key, receipt.kind, receipt.callId, receipt.name],
        ),
      );
      return rows.length > 0;
    },

    async settleReceipt(accountId, sessionId, key: ReceiptKey, settlement: ReceiptSettlement) {
      await db.run((query) =>
        query(
          `UPDATE rally_tool_receipts r SET status = $6, result = $7::jsonb, settled_at = ${NOW}
           FROM rally_sessions s WHERE s.id = r.session_id AND s.account_id = $2
             AND r.session_id = $3 AND r.turn_id = $4 AND r.key = $5`,
          [clock(), accountId, sessionId, key.turnId, key.key, settlement.status, JSON.stringify(settlement.result ?? null)],
        ),
      );
    },
  };
}

/**
 * Whether a free session stays free: it is marked at its budget, or its usage,
 * with any cost this write adds, has reached the limit (one rule for every
 * write that hands over, so none starts a turn past the budget).
 */
function atBudget(session: SessionRow, usageMicro: number = session.usage_cost_micro, limit: number | null = session.budget_limit_micro): boolean {
  return session.status === "budget_reached" || (limit !== null && usageMicro >= limit);
}

/** Integer micro-dollars throughout, so the total is exactly the sum of what was added. */
function addCost(session: SessionRow, cost: { costMicro: number; participant: string | null } | undefined): Partial<SessionRow> {
  if (!cost || cost.costMicro === 0) return {};
  const changes: Partial<SessionRow> = { usage_cost_micro: session.usage_cost_micro + cost.costMicro };
  if (cost.participant !== null) {
    changes.usage_by_participant_micro = {
      ...session.usage_by_participant_micro,
      [cost.participant]: (session.usage_by_participant_micro[cost.participant] ?? 0) + cost.costMicro,
    };
  }
  return changes;
}
