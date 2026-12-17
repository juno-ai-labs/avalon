import pg from "pg";
import { mintId } from "../ids";
import type {
  AppendInput,
  AppendResult,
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
  ScheduledWrite,
  SessionChanges,
  SessionRecord,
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
   * where a connection cannot outlive the request that opened it.
   */
  connections?: "pool" | "client";
}

export const DEFAULT_LEASE_MS = 30_000;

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

/**
 * A connection to Postgres in the shape the store uses: `run` for one or more
 * statements on one connection, `transaction` for statements that commit
 * together. Exported so an adapter beside the store (the hosted platform's
 * accounts and ledger) shares its pools and its Workers handling.
 */
export function openPostgres(connectionString: string, mode: "pool" | "client" = isWorkers() ? "client" : "pool"): Db {
  const withConnection = async <T>(fn: (client: pg.ClientBase) => Promise<T>): Promise<T> => {
    if (mode === "client") {
      const client = new pg.Client({ connectionString, types });
      await client.connect();
      try {
        return await fn(client);
      } finally {
        await client.end().catch(() => undefined);
      }
    }
    let pool = pools.get(connectionString);
    if (!pool) {
      pool = new pg.Pool({ connectionString, types });
      pools.set(connectionString, pool);
    }
    const client = await pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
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
  created_at: number;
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
  now: number;
}

/**
 * The Postgres store. Each guarantee is one transaction that starts by
 * locking the session's row, so writes to one session are serial and writes
 * to different sessions never wait on each other.
 */
export function postgresStore(connectionString: string, options: PostgresStoreOptions = {}): SessionStore {
  const db = openPostgres(connectionString, options.connections);
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const clock = () => options.clock?.() ?? null;

  const lock = async (query: Query, accountId: string, sessionId: string, clientIds: string[] = [], steersAfter: number | null = null): Promise<Snapshot | null> => {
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
         ${NOW} AS now
       FROM rally_sessions s WHERE s.account_id = $2 AND s.id = $3`,
      [clock(), accountId, sessionId, clientIds, steersAfter],
    );
    return row ?? null;
  };

  const leaseHeld = (session: SessionRow, lease: Lease) =>
    session.holder_turn_id === lease.turnId && session.lease_token === lease.token;

  /** Writes what a transaction decided, skipping empty statements. */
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
      session: Partial<SessionRow>;
    },
  ) => {
    await insertEvents(query, sessionId, writes.batch.rows);
    if (writes.clientIds?.length) {
      await query(
        `INSERT INTO rally_client_events (session_id, client_id) SELECT $1, unnest($2::text[])`,
        [sessionId, writes.clientIds],
      );
    }
    if (writes.newTurns?.length) {
      await query(
        `INSERT INTO rally_turns (session_id, id, status, on_behalf_of, message_id, message_sequence, agent, usage, cancel_requested, created_at)
         SELECT $1, r.id, r.status, r.on_behalf_of, r.message_id, r.message_sequence, r.agent, r.usage, r.cancel_requested, r.created_at
         FROM jsonb_to_recordset($2::jsonb) AS r(id text, status text, on_behalf_of text, message_id text, message_sequence bigint, agent jsonb, usage jsonb, cancel_requested boolean, created_at bigint)`,
        [sessionId, JSON.stringify(writes.newTurns)],
      );
    }
    if (writes.turnUpdates?.size) {
      const rows = [...writes.turnUpdates].map(([id, changes]) => ({ id, ...changes }));
      await query(
        `UPDATE rally_turns t SET
           status = coalesce(r.status, t.status),
           usage = coalesce(r.usage, t.usage),
           cancel_requested = coalesce(r.cancel_requested, t.cancel_requested)
         FROM jsonb_to_recordset($2::jsonb) AS r(id text, status text, usage jsonb, cancel_requested boolean)
         WHERE t.session_id = $1 AND t.id = r.id`,
        [sessionId, JSON.stringify(rows)],
      );
    }
    if (writes.newPending?.length) {
      await query(
        `INSERT INTO rally_pending_calls (session_id, id, call_id, turn_id, name, arguments, on_behalf_of, parent_id, status, output, is_error, emitted_at)
         SELECT $1, r.id, r.call_id, r.turn_id, r.name, r.arguments, r.on_behalf_of, r.parent_id, r.status, r.output, r.is_error, r.emitted_at
         FROM jsonb_to_recordset($2::jsonb) AS r(id text, call_id text, turn_id text, name text, arguments text, on_behalf_of text, parent_id text, status text, output jsonb, is_error boolean, emitted_at bigint)`,
        [sessionId, JSON.stringify(writes.newPending)],
      );
    }
    if (writes.pendingUpdates?.size) {
      const rows = [...writes.pendingUpdates.values()];
      await query(
        `UPDATE rally_pending_calls c SET
           status = r.status,
           output = coalesce(r.output, c.output),
           is_error = coalesce(r.is_error, c.is_error)
         FROM jsonb_to_recordset($2::jsonb) AS r(id text, status text, output jsonb, is_error boolean)
         WHERE c.session_id = $1 AND c.id = r.id`,
        [sessionId, JSON.stringify(rows)],
      );
    }
    const session = { ...writes.session, last_sequence: writes.batch.sequence };
    const columns = Object.keys(session) as (keyof SessionRow)[];
    const assignments = columns.map((column, index) => {
      const json = column === "usage_by_participant_micro" || column === "agent" || column === "metadata";
      return `${column} = $${index + 2}${json ? "::jsonb" : ""}`;
    });
    await query(
      `UPDATE rally_sessions SET ${assignments.join(", ")} WHERE id = $1`,
      [sessionId, ...columns.map((column) => {
        const value = session[column];
        return value !== null && typeof value === "object" ? JSON.stringify(value) : value;
      })],
    );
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
    async create(input: NewSession) {
      await db.transaction(async (query) => {
        const [{ now }] = (await query<{ now: number }>(`SELECT ${NOW} AS now`, [clock()])) as [{ now: number }];
        const batch = new EventBatch(0, now);
        for (const item of input.items) {
          batch.add({ type: "session.item.done", turn_id: null, item: { ...item, imported: true } });
        }
        await query(
          `INSERT INTO rally_sessions (id, account_id, status, agent, budget_limit_micro, metadata, last_sequence, created_at)
           VALUES ($1, $2, 'idle', $3::jsonb, $4, $5::jsonb, $6, $7)`,
          [input.id, input.accountId, JSON.stringify(input.agent), input.budgetLimitMicro, JSON.stringify(input.metadata), batch.sequence, now],
        );
        if (input.participants.length > 0) {
          await query(
            `INSERT INTO rally_participants (session_id, id, name, instructions, tools, metadata, joined_sequence)
             SELECT $1, r.id, r.name, r.instructions, r.tools, r.metadata, 0
             FROM jsonb_to_recordset($2::jsonb) AS r(id text, name text, instructions text, tools jsonb, metadata jsonb)`,
            [input.id, JSON.stringify(input.participants)],
          );
        }
        await insertCredentials(query, input.id, input.credentials, now);
        await insertEvents(query, input.id, batch.rows);
      });
    },

    async load(accountId, sessionId, clientIds = []) {
      const [row] = await db.run((query) =>
        query<{
          session: SessionRow | null;
          participants: { id: string; name: string; instructions: string | null; tools: Record<string, unknown>[]; metadata: Record<string, unknown> }[];
          credentials: { participant_id: string; server_label: string; server_url: string; tool_list: unknown[] | null }[];
          items: EventRow[];
          holder: TurnRow | null;
          queued: TurnRow[];
          pending: PendingRow[];
          receipts: { turn_id: string; key: string; kind: "mcp"; call_id: string; name: string; status: ReceiptRecord["status"]; result: unknown }[];
          stored: string[];
          now: number;
        }>(
          `WITH s AS (SELECT * FROM rally_sessions WHERE account_id = $2 AND id = $3),
           c AS (SELECT max(e.sequence) AS at FROM rally_events e JOIN s ON e.session_id = s.id WHERE e.type = 'session.compaction'),
           cmp AS (SELECT c.at, coalesce((SELECT (e.payload->>'from_sequence')::bigint FROM rally_events e JOIN s ON e.session_id = s.id WHERE e.sequence = c.at), c.at, 0) AS from_sequence FROM c)
           SELECT
             (SELECT row_to_json(s) FROM s) AS session,
             (SELECT coalesce(json_agg(json_build_object('id', p.id, 'name', p.name, 'instructions', p.instructions, 'tools', p.tools, 'metadata', p.metadata) ORDER BY p.joined_sequence, p.id), '[]')
                FROM rally_participants p JOIN s ON p.session_id = s.id WHERE p.left_sequence IS NULL) AS participants,
             (SELECT coalesce(json_agg(json_build_object('participant_id', k.participant_id, 'server_label', k.server_label, 'server_url', k.server_url, 'tool_list', k.tool_list)), '[]')
                FROM rally_credentials k JOIN s ON k.session_id = s.id) AS credentials,
             (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.type = 'session.compaction' DESC, e.sequence), '[]')
                FROM rally_events e JOIN s ON e.session_id = s.id CROSS JOIN cmp
                WHERE (e.type = 'session.item.done' AND e.sequence >= cmp.from_sequence) OR e.sequence = cmp.at) AS items,
             (SELECT row_to_json(t) FROM rally_turns t JOIN s ON t.session_id = s.id AND t.id = s.holder_turn_id) AS holder,
             (SELECT coalesce(json_agg(t ORDER BY t.message_sequence, t.created_at), '[]') FROM rally_turns t JOIN s ON t.session_id = s.id WHERE t.status = 'queued') AS queued,
             (SELECT coalesce(json_agg(pc ORDER BY pc.emitted_at, pc.id), '[]') FROM rally_pending_calls pc JOIN s ON pc.session_id = s.id
                WHERE pc.status = 'waiting' OR pc.turn_id = s.holder_turn_id) AS pending,
             (SELECT coalesce(json_agg(r ORDER BY r.created_at, r.key), '[]') FROM rally_tool_receipts r JOIN s ON r.session_id = s.id WHERE r.turn_id = s.holder_turn_id) AS receipts,
             (SELECT coalesce(json_agg(k.client_id), '[]') FROM rally_client_events k JOIN s ON k.session_id = s.id WHERE k.client_id = ANY($4::text[])) AS stored,
             ${NOW} AS now`,
          [clock(), accountId, sessionId, clientIds],
        ),
      );
      if (!row?.session) return null;
      const loaded: LoadedSession = {
        session: toSession(row.session),
        participants: row.participants.map((participant) => ({ ...participant })),
        credentials: row.credentials.map((credential) => ({
          participantId: credential.participant_id === SHARED ? null : credential.participant_id,
          serverLabel: credential.server_label,
          serverUrl: credential.server_url,
          toolList: credential.tool_list,
        })),
        items: row.items.map((event) => ({
          ...(event.payload.item as Record<string, unknown>),
          ...(event.type === "session.compaction" ? { type: "compaction" } : {}),
          sequence: event.sequence,
          turn_id: event.turn_id,
        })),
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

    async append(accountId, sessionId, input: AppendInput): Promise<AppendResult> {
      const clientIds = input.entries.map((entry) => entry.clientId).filter((id): id is string => typeof id === "string");
      return db.transaction(async (query) => {
        const snapshot = await lock(query, accountId, sessionId, clientIds);
        if (!snapshot || (input.lease && !leaseHeld(snapshot.session, input.lease))) {
          return {
            written: false,
            events: [],
            duplicates: [],
            granted: null,
            usageTotalMicro: snapshot?.session.usage_cost_micro ?? 0,
            budgetLimitMicro: snapshot?.session.budget_limit_micro ?? null,
          };
        }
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
          const [repaired] = await query<{ unknown: string[]; steers: EventRow[] }>(
            `WITH marked AS (
               UPDATE rally_tool_receipts SET status = 'unknown', settled_at = $3
               WHERE session_id = $1 AND turn_id = $2 AND status = 'started' RETURNING call_id)
             SELECT (SELECT coalesce(json_agg(call_id), '[]') FROM marked) AS unknown,
               (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.sequence), '[]') FROM rally_events e
                  WHERE e.session_id = $1 AND e.type = 'session.item.done' AND e.payload->'item'->>'delivery' = 'steer'
                    AND e.sequence > (SELECT coalesce(max(sequence), 0) FROM rally_events WHERE session_id = $1 AND turn_id = $2)) AS steers`,
            [sessionId, interrupt, now],
          );
          turnUpdates.set(holder.id, { status: "interrupted" });
          batch.add({ type: "session.turn.interrupted", turn_id: holder.id, usage: holder.usage, call_ids: repaired!.unknown });
          // A steer that joined the turn after its last stored event, when the
          // request running it was already gone, was never read: it is queued
          // as its own turn, as a release queues one (unless the turn was cancelled).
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
          // is running for its author; otherwise it is queued as its own turn.
          const steers = entry.steer !== undefined && holder?.status === "in_progress" && holder.on_behalf_of === entry.steer.author;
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
        const statusChanged = holder?.id !== session.holder_turn_id || holder?.status !== snapshot.holder?.status;
        if (statusChanged || granted) {
          sessionChanges.status = settleStatus(batch, session.status, holder, [...waiting, ...newPending], atBudget(session, sessionChanges.usage_cost_micro));
        }
        Object.assign(sessionChanges, sessionLease);
        await flush(query, sessionId, { batch, clientIds: accepted, newTurns, turnUpdates, newPending, pendingUpdates, session: sessionChanges });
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

    async renewTurn(accountId, sessionId, lease, afterSequence): Promise<RenewResult> {
      return db.run(async (query) => {
        // Two statements, as `lock` is two: the update waits for a write that
        // holds the row (a cancel, a steer), and a read in the same statement
        // would see the snapshot taken before that write committed.
        const renewed = await query(
          `UPDATE rally_sessions SET lease_expires_at = ${NOW} + $6
           WHERE account_id = $2 AND id = $3 AND holder_turn_id = $4 AND lease_token = $5 RETURNING id`,
          [clock(), accountId, sessionId, lease.turnId, lease.token, leaseMs],
        );
        if (renewed.length === 0) return { held: false, cancelRequested: false, events: [] };
        const [row] = await query<{ cancel: boolean; events: EventRow[] }>(
          `SELECT coalesce((SELECT cancel_requested FROM rally_turns WHERE session_id = $1 AND id = $2), false) AS cancel,
             (SELECT coalesce(json_agg(${EVENT_JSON} ORDER BY e.sequence), '[]') FROM rally_events e
                WHERE e.session_id = $1 AND e.sequence > $3 AND e.type <> 'session.compaction') AS events`,
          [sessionId, lease.turnId, afterSequence],
        );
        return { held: true, cancelRequested: row?.cancel ?? false, events: (row?.events ?? []).map(toEvent) };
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

    async update(accountId, sessionId, changes: SessionChanges): Promise<ScheduledWrite | null> {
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
        if (changes.credentials) {
          await query(`DELETE FROM rally_credentials WHERE session_id = $1 AND participant_id = $2`, [sessionId, SHARED]);
          await insertCredentials(query, sessionId, changes.credentials, now);
        }
        // A raised budget frees the session: the queue it held moves now, not at the next message.
        const turnUpdates = new Map<string, Partial<TurnRow>>();
        const handed = snapshot.holder || budgetReached ? null : handOver(batch, [...snapshot.queued], turnUpdates, now);
        if (handed) Object.assign(sessionChanges, handed.columns);
        if (handed || (!snapshot.holder && budgetReached !== (session.status === "budget_reached"))) {
          sessionChanges.status = settleStatus(batch, session.status, handed?.turn ?? snapshot.holder, snapshot.waiting, budgetReached);
        }
        await flush(query, sessionId, { batch, turnUpdates, session: sessionChanges });
        return { events: batch.events, granted: handed?.lease ?? null };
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
        const snapshot = await lock(query, accountId, sessionId);
        if (!snapshot) return null;
        const { session, now } = snapshot;
        const batch = new EventBatch(session.last_sequence, now);
        const [existing] = await query<{ left_sequence: number | null }>(
          `SELECT left_sequence FROM rally_participants WHERE session_id = $1 AND id = $2`,
          [sessionId, participant.id],
        );
        const joining = !existing || existing.left_sequence !== null;
        await query(
          `INSERT INTO rally_participants (session_id, id, name, instructions, tools, metadata, joined_sequence, left_sequence)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, NULL)
           ON CONFLICT (session_id, id) DO UPDATE SET name = excluded.name, instructions = excluded.instructions,
             tools = excluded.tools, metadata = excluded.metadata, left_sequence = NULL,
             joined_sequence = CASE WHEN rally_participants.left_sequence IS NULL THEN rally_participants.joined_sequence ELSE excluded.joined_sequence END`,
          [sessionId, participant.id, participant.name, participant.instructions, JSON.stringify(participant.tools), JSON.stringify(participant.metadata), session.last_sequence + 1],
        );
        await query(`DELETE FROM rally_credentials WHERE session_id = $1 AND participant_id = $2`, [sessionId, participant.id]);
        await insertCredentials(query, sessionId, credentials, now);
        batch.add({ type: joining ? "session.participant.joined" : "session.participant.updated", turn_id: null, participant });
        await flush(query, sessionId, { batch, session: {} });
        return batch.events;
      });
    },

    async removeParticipant(accountId, sessionId, participantId) {
      return db.transaction(async (query) => {
        const snapshot = await lock(query, accountId, sessionId);
        if (!snapshot) return null;
        const { session, now } = snapshot;
        const left = await query(
          `UPDATE rally_participants SET left_sequence = $3 WHERE session_id = $1 AND id = $2 AND left_sequence IS NULL RETURNING id`,
          [sessionId, participantId, session.last_sequence + 1],
        );
        if (left.length === 0) return null;
        await query(`DELETE FROM rally_credentials WHERE session_id = $1 AND participant_id = $2`, [sessionId, participantId]);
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
        await flush(query, sessionId, { batch, turnUpdates, pendingUpdates, session: sessionChanges });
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
      return db.transaction(async (query) => {
        // FOR SHARE, not FOR UPDATE: it waits for any write that holds the
        // row, such as an interrupt marking this turn's receipts `unknown`,
        // and then reads the lease that write left; but a program's calls
        // made together share it and do not wait on one another.
        const held = await query(
          `SELECT 1 FROM rally_sessions WHERE account_id = $1 AND id = $2 AND holder_turn_id = $3 AND lease_token = $4 FOR SHARE`,
          [accountId, sessionId, lease.turnId, lease.token],
        );
        if (held.length === 0) return false;
        const rows = await query(
          `INSERT INTO rally_tool_receipts (session_id, turn_id, key, kind, call_id, name, status, created_at)
           VALUES ($2, $3, $4, $5, $6, $7, 'started', ${NOW})
           ON CONFLICT DO NOTHING RETURNING key`,
          [clock(), sessionId, receipt.turnId, receipt.key, receipt.kind, receipt.callId, receipt.name],
        );
        return rows.length > 0;
      });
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

async function insertCredentials(query: Query, sessionId: string, credentials: CredentialRecord[], now: number): Promise<void> {
  if (credentials.length === 0) return;
  await query(
    `INSERT INTO rally_credentials (session_id, participant_id, server_label, server_url, ciphertext, tool_list, updated_at)
     SELECT $1, r.participant_id, r.server_label, r.server_url, r.ciphertext, r.tool_list, $3
     FROM jsonb_to_recordset($2::jsonb) AS r(participant_id text, server_label text, server_url text, ciphertext text, tool_list jsonb)`,
    [
      sessionId,
      JSON.stringify(credentials.map((credential) => ({
        participant_id: credential.participantId ?? SHARED,
        server_label: credential.serverLabel,
        server_url: credential.serverUrl,
        ciphertext: credential.ciphertext,
        tool_list: credential.toolList,
      }))),
      now,
    ],
  );
}

async function insertEvents(query: Query, sessionId: string, rows: EventRow[]): Promise<void> {
  if (rows.length === 0) return;
  await query(
    `INSERT INTO rally_events (session_id, sequence, id, type, turn_id, payload, created_at)
     SELECT $1, r.sequence, r.id, r.type, r.turn_id, r.payload, r.created_at
     FROM jsonb_to_recordset($2::jsonb) AS r(sequence bigint, id text, type text, turn_id text, payload jsonb, created_at bigint)`,
    [sessionId, JSON.stringify(rows)],
  );
}
