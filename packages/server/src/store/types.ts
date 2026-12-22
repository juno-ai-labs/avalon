import type { Item, SessionStatus, TurnStatus } from "@rally/contracts";

/**
 * The store a session lives in. Every method takes the account id, and none
 * succeeds without the session's own (guarantee 6).
 *
 * The guarantees every store must keep are listed in `suite.ts`, which checks
 * them; a self-hoster runs that suite against a store of their own.
 */
export interface SessionStore {
  /**
   * Stores a new session, as one write, and returns what only the store
   * knows about it: its creation time and last sequence. Everything else in
   * the session's view is what the caller passed, so a create needs no read
   * back: the caller builds the view `load` would give from its own input.
   */
  create(input: NewSession): Promise<CreatedSession>;
  /**
   * One round trip: the session and everything a request needs to run it.
   * With `clientIds`, also which of them are already stored, so a retried
   * request skips work its first attempt paid for.
   */
  load(accountId: string, sessionId: string, clientIds?: string[]): Promise<LoadedSession | null>;
  /**
   * One round trip: the session's row and its current participants, without
   * the transcript, for a request that only shows or checks the session.
   */
  loadHead(accountId: string, sessionId: string): Promise<SessionHead | null>;
  /**
   * One transaction: applies the repair, assigns sequences, stores events, new
   * turns and pending calls, answers waiting calls, stores each entry's client
   * id, and hands the session to the next turn. With `lease`, writes nothing
   * unless that lease is current; with `ifLatestCompaction`, nothing unless
   * the latest compaction is the one named.
   */
  append(accountId: string, sessionId: string, input: AppendInput): Promise<AppendResult>;
  /**
   * Extends the lease. Reports whether it is still held, any cancel or
   * steer stored after `afterSequence`, and the budget. Records `readThrough`
   * (default `afterSequence`), the sequence through which the turn gave its
   * author's steers to the model: an interrupt repair queues a turn for any
   * steer after it, as `releaseTurn` does for its own `readThrough`. A grant
   * records the grant's last sequence until the turn's first renewal.
   */
  renewTurn(accountId: string, sessionId: string, lease: Lease, afterSequence: number, readThrough?: number): Promise<RenewResult>;
  /**
   * Ends the holder's turn. Hands the session to the oldest queued turn, or
   * with `waiting` keeps the turn as the holder with no lease, or with
   * `holdQueue` leaves the queue for a later write. A session whose usage
   * reached its budget, as the store reads both under its lock, is marked
   * `budget_reached` and hands over nothing.
   */
  releaseTurn(accountId: string, sessionId: string, lease: Lease, input: ReleaseInput): Promise<ReleaseResult>;
  listEvents(accountId: string, sessionId: string, after: number, limit: number | null): Promise<StoredEvent[] | null>;
  /**
   * Applies the changes, then hands a free session to the oldest queued turn,
   * as `append` does. Returns the session's head as the write left it.
   */
  update(accountId: string, sessionId: string, changes: SessionChanges): Promise<SessionUpdate | null>;
  delete(accountId: string, sessionId: string): Promise<boolean>;
  /** Adds or replaces a participant with their credential entries, as a whole. */
  putParticipant(accountId: string, sessionId: string, participant: ParticipantRecord, credentials: CredentialRecord[]): Promise<StoredEvent[] | null>;
  /**
   * Marks a participant as left, deletes their credentials, and cancels a turn
   * that acts for them. Hands a free session to the oldest queued turn left.
   */
  removeParticipant(accountId: string, sessionId: string, participantId: string): Promise<ScheduledWrite | null>;
  /** Read at call time, so a replaced token takes effect at once. */
  getCredential(accountId: string, sessionId: string, participantId: string | null, serverLabel: string): Promise<CredentialRecord | null>;
  /** Caches a server's tool list on its credential row. */
  putToolList(accountId: string, sessionId: string, participantId: string | null, serverLabel: string, tools: unknown[]): Promise<void>;
  /**
   * Writes an MCP call's receipt before the call. Returns false and writes
   * nothing unless the lease is current, checked under the session's lock so
   * an interrupt that marks the turn's receipts `unknown` cannot miss it.
   */
  startReceipt(accountId: string, sessionId: string, lease: Lease, receipt: ReceiptStart): Promise<boolean>;
  /** Settles a receipt after the call. */
  settleReceipt(accountId: string, sessionId: string, key: ReceiptKey, settlement: ReceiptSettlement): Promise<void>;
}

export interface Lease {
  turnId: string;
  token: string;
}

export interface NewSession {
  id: string;
  accountId: string;
  agent: Record<string, unknown>;
  /** The budget in whole micro-dollars, or null for none. */
  budgetLimitMicro: number | null;
  metadata: Record<string, unknown>;
  participants: ParticipantRecord[];
  credentials: CredentialRecord[];
  /** Seeded transcript items, stored as `session.item.done` with `imported: true`. */
  items: Item[];
}

/** What `create` stored that its input does not say. */
export interface CreatedSession {
  /** The store's clock when the session was created, in milliseconds since the epoch. */
  createdAt: number;
  /** The sequence of the last imported item, or 0. */
  lastSequence: number;
}

/** A session's row and its current participants, in the order `load` returns them. */
export interface SessionHead {
  session: SessionRecord;
  participants: ParticipantRecord[];
}

export interface ParticipantRecord {
  id: string;
  name: string;
  instructions: string | null;
  /** Tool definitions without `authorization` or `headers`. */
  tools: Record<string, unknown>[];
  metadata: Record<string, unknown>;
}

export interface CredentialRecord {
  /** Null for the agent's shared entry. */
  participantId: string | null;
  serverLabel: string;
  serverUrl: string;
  /** The encrypted `authorization` and `headers`, or null for an entry with neither. */
  ciphertext: string | null;
  /** The server's tools as last listed, or null when not yet listed. */
  toolList: unknown[] | null;
}

export interface StoredEvent {
  id: string;
  sequence: number;
  type: string;
  turn_id: string | null;
  /** Unix seconds. */
  created_at: number;
  [field: string]: unknown;
}

/** Where a turn started: its `session.turn.created` event. */
export interface TurnStart {
  turnId: string;
  sequence: number;
  /** The message the turn answers, or null when none. */
  messageId: string | null;
  /** The turn's `TurnRecord.messageSequence`. */
  messageSequence: number;
}

/** A steer its turn never read, and the turn queued to read it: its `session.message.requeued` event. */
export interface RequeuedSteer {
  messageId: string;
  turnId: string;
}

export interface TurnRecord {
  id: string;
  status: TurnStatus;
  onBehalfOf: string | null;
  messageId: string | null;
  /**
   * Queued turns run in this order. The sequence of the message that started
   * it; for a `session.input.respond`, which names a message already stored,
   * the last sequence when it was written.
   */
  messageSequence: number;
  agent: Record<string, unknown>;
  usage: { cost: number; input_tokens: number; output_tokens: number };
  cancelRequested: boolean;
}

export interface PendingCallRecord {
  /**
   * Rally's id for the call: the id of the `function_call` item it was handed
   * out as. The key, because an upstream may reuse a call id, even within one
   * turn, once the earlier call is answered.
   */
  id: string;
  /** The upstream's call id: what the developer answers and the model reads. */
  callId: string;
  turnId: string;
  name: string;
  arguments: string;
  onBehalfOf: string | null;
  parentId: string | null;
  status: "waiting" | "answered" | "overtime" | "cancelled";
  /** The store's time when it was emitted, in milliseconds since the epoch. */
  emittedAt: number;
  output: unknown;
  isError: boolean;
}

export type ReceiptStatus = "started" | "succeeded" | "failed" | "not_run" | "unknown";

export interface ReceiptKey {
  turnId: string;
  key: string;
}

export interface ReceiptStart extends ReceiptKey {
  kind: "mcp";
  callId: string;
  name: string;
}

export interface ReceiptSettlement {
  status: Exclude<ReceiptStatus, "started">;
  result: unknown;
}

export interface ReceiptRecord extends ReceiptStart {
  status: ReceiptStatus;
  result: unknown;
}

export interface SessionRecord {
  id: string;
  accountId: string;
  status: SessionStatus;
  agent: Record<string, unknown>;
  /**
   * Money is whole micro-dollars (`costToMicro`), summed and compared as
   * integers; the wire converts to dollars at the edge.
   */
  budgetLimitMicro: number | null;
  usageCostMicro: number;
  usageByParticipantMicro: Record<string, number>;
  lastSequence: number;
  metadata: Record<string, unknown>;
  createdAt: number;
  holderTurnId: string | null;
  leaseExpiresAt: number | null;
}

export interface LoadedSession {
  session: SessionRecord;
  /**
   * Current participants: those not removed, in the order they joined, and
   * by id among those who joined together (the roster a session was created with).
   */
  participants: ParticipantRecord[];
  /** Credential entries without ciphertext, with their cached tool lists. */
  credentials: Omit<CredentialRecord, "ciphertext">[];
  /**
   * The transcript the model reads, each item with its sequence and its
   * event's `turn_id` (null for a person's message), by which a turn puts an
   * earlier turn's answer before the message it never read. With no
   * compaction, every item in sequence order. After a `session.compaction`
   * event, its `compaction` item first, then every item from its
   * `from_sequence` on, in sequence order, and nothing older
   * (`CompactionEvent`).
   */
  items: (Item & { sequence: number })[];
  /**
   * Each `session.turn.created` event in the same window as `items`, in
   * sequence order: a turn reads the session when it starts, so a message
   * stored while an earlier turn ran is read after that turn's answer.
   */
  turnStarts: TurnStart[];
  /**
   * Each `session.message.requeued` event in the same
   * window: a steer its turn never read, which the requeued turn reads when
   * it starts. Every other steer was read by the turn it joined.
   */
  requeued: RequeuedSteer[];
  /** The turn that holds the session, if any. */
  holder: TurnRecord | null;
  /** Queued turns in message order. */
  queued: TurnRecord[];
  pendingCalls: PendingCallRecord[];
  /** Receipts of the holder turn. */
  receipts: ReceiptRecord[];
  /** Which of the client ids `load` was given are already stored. */
  storedClientIds: string[];
  /** The store's clock, in milliseconds since the epoch. */
  now: number;
}

/** What `load` found that time has settled, computed without writing. */
export interface Repair {
  /** The running holder whose lease expired, marked interrupted. */
  interruptTurnId?: string;
  /** Waiting calls past 60 seconds, answered with this output (`tool_result_not_received`). */
  overtimeCalls?: { callId: string; output: string }[];
}

export interface NewTurn {
  id: string;
  onBehalfOf: string | null;
  messageId: string | null;
  agent: Record<string, unknown>;
}

/**
 * One unit of a request: its events, appended once per client id, with the
 * turn it starts. The client id is stored whether or not the entry has events,
 * so a retried entry with none (a respond, a cancel) is still a duplicate.
 */
export interface AppendEntry {
  clientId?: string | undefined;
  events: NewEvent[];
  turn?: NewTurn;
  /** Pending function calls this entry emits. */
  pendingCalls?: Omit<PendingCallRecord, "status" | "emittedAt" | "output" | "isError">[];
  /** A function call this entry answers. */
  answer?: { callId: string; output: unknown; isError: boolean };
  /**
   * A turn this entry asks to cancel. `turnId: null` cancels whichever turn
   * holds the session when the write runs, resolved under the lock.
   */
  cancel?: { turnId: string | null };
  /**
   * A message that asks to steer the running turn. Decided under the lock:
   * when the holder is running a turn for `author`, `steer.events` are stored
   * in place of `events`, and `turn` is not created. Otherwise `events` and
   * `turn` are stored as for any entry: the message is queued instead.
   * `steer.events` store the message as a `session.item.done` whose item has
   * `delivery: "steer"`: that is how `releaseTurn` finds a steer the turn never read.
   */
  steer?: { author: string | null; events: NewEvent[] };
}

export interface NewEvent {
  type: string;
  turn_id?: string | null;
  [field: string]: unknown;
}

/**
 * The event a session's compaction appends, under the turn's lease. `item`
 * is the `compaction` item holding the summary; `from_sequence` is the first
 * sequence the summary does not cover, so the kept tail and anything stored
 * while the summary was written survive. `load` returns the latest one's item
 * first and then every transcript item from `from_sequence` on (guarantee
 * 13). It is the server's own record: `listEvents` and `renewTurn` never
 * return it.
 */
export interface CompactionEvent extends NewEvent {
  type: "session.compaction";
  item: Item;
  from_sequence: number;
}

export interface AppendInput {
  entries: AppendEntry[];
  repair?: Repair;
  /** A holder's append: written only if this lease is current. */
  lease?: Lease;
  /** Cost to add to the session's totals, and to the participant's when one is named, in micro-dollars. */
  addCost?: { costMicro: number; participant: string | null };
  /** When true, hand the session to the next turn if it is free. */
  schedule?: boolean;
  /**
   * MCP receipts this write settles, in the same transaction as the items
   * that report the calls: an MCP call costs its receipt's start and this
   * write, not a third round trip. Settled only if the write is.
   */
  settleReceipts?: { key: ReceiptKey; settlement: ReceiptSettlement }[];
  /**
   * Write only if the session's latest `session.compaction` is still this one
   * (its sequence, null for none), checked under the lock. It fences a
   * compaction written after its turn was released, which no lease can: a
   * later compaction already written wins, and this one writes nothing.
   */
  ifLatestCompaction?: number | null;
}

export interface AppendResult {
  /**
   * False when `lease` was given and is no longer current, or
   * `ifLatestCompaction` no longer names the latest compaction: nothing was written.
   */
  written: boolean;
  events: StoredEvent[];
  /** Client ids that were already stored and skipped. */
  duplicates: string[];
  /** The turn this request now holds, with its lease. */
  granted: Lease | null;
  /**
   * The session's usage after this write, in micro-dollars: exactly the
   * stored total, this write's `addCost` included. A running turn checks its
   * budget against it.
   */
  usageTotalMicro: number;
  /**
   * The session's budget as this write found it, in micro-dollars: a running
   * turn checks against it, so a budget changed mid-turn applies from its
   * next append.
   */
  budgetLimitMicro: number | null;
}

export interface RenewResult {
  held: boolean;
  cancelRequested: boolean;
  /** Events others appended after the given sequence. */
  events: StoredEvent[];
  /**
   * The session's budget, in micro-dollars, as of the renewal: a running
   * turn refreshes its limit from it, as from an append. Null when not held.
   */
  budgetLimitMicro: number | null;
}

export interface ReleaseInput {
  status: Exclude<TurnStatus, "queued" | "in_progress">;
  /**
   * The sequence through which the turn read its author's steers. A steer
   * stored after it was never read: the store queues a turn for it, unless
   * the turn is `waiting` (it reads the whole transcript when it resumes) or
   * cancelled (a cancel, or its author leaving, stops what they asked for).
   */
  readThrough: number;
  usage: { cost: number; input_tokens: number; output_tokens: number };
  /** Events to store with the release, before any status event. */
  events: NewEvent[];
  /**
   * Keep the turn as holder with no lease, waiting on the developer. A turn
   * whose cancel was requested is settled `cancelled` instead, each of its
   * calls answered with `TURN_CANCELLED_OUTPUT`.
   */
  waiting?: { pendingCalls: Omit<PendingCallRecord, "status" | "emittedAt" | "output" | "isError">[] };
  /**
   * Leave queued turns queued instead of handing over, with the session
   * `idle` (the account ran out of credit). The next write that schedules,
   * such as the next message, starts the oldest.
   */
  holdQueue?: boolean;
  /** Cost not yet added to the session's totals, in micro-dollars. */
  addCost?: { costMicro: number; participant: string | null };
}

export interface ReleaseResult {
  released: boolean;
  events: StoredEvent[];
  /** The next queued turn, now held under a new lease. */
  next: Lease | null;
}

/** A write that may have freed the session, and the queued turn it handed it to. */
export interface ScheduledWrite {
  events: StoredEvent[];
  /** The oldest queued turn, now held under a new lease, when the write left the session free. */
  granted: Lease | null;
}

export interface SessionUpdate extends ScheduledWrite {
  /** The session's row and participants as this write left them, before any turn it granted runs. */
  head: SessionHead;
}

export interface SessionChanges {
  agent?: Record<string, unknown>;
  /** The new budget in micro-dollars, or null to remove it. */
  budgetLimitMicro?: number | null;
  metadata?: Record<string, unknown>;
  /** Replaces the agent's shared credential entries. */
  credentials?: CredentialRecord[];
}

/**
 * How long Rally waits for a function result (settled 2026-12-17). The store
 * writes it into `session.requires_action` as each call's `expires_at`; the
 * session code repairs a call that waited longer.
 */
export const FUNCTION_RESULT_WAIT_MS = 60_000;

/**
 * The output a store gives each call a turn handed out when the turn is
 * cancelled before the call is answered, in the same transaction. Every
 * `function_call` the model reads must have an output, or the upstream
 * refuses every later request; this one says the outcome is unknown, in the
 * shape of a refusal (`refusalOutput`).
 */
export const TURN_CANCELLED_OUTPUT = JSON.stringify({
  error: {
    code: "turn_cancelled",
    message: "The turn that made this call was cancelled before its result arrived. It may or may not have run. Do not call it again unless someone asks again.",
  },
});
