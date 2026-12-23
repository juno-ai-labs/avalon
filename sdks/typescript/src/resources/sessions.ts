import type { RequestOptions, Stream, Transport } from "../core.js";
import { PagePromise, requestJSON, requestStream, retriesFor, route } from "../core.js";
import type {
  AddressingMode,
  AddressingParam,
  AddressingResult,
  FunctionCallOutput,
  InputContent,
  InputItem,
  InputMessage,
  JsonObject,
  OutputItem,
  ParticipantParam,
  SessionTool,
  SessionToolView,
} from "./shared.js";

// Requests

/**
 * The agent of a session. Fields Rally does not read (`temperature`,
 * `reasoning` and the rest) go to the model on every turn.
 */
export interface AgentParam {
  model: string;
  instructions?: string;
  /** Shared tools, used for anyone. MCP tokens here are the agent's own. */
  tools?: SessionTool[];
  addressing?: AddressingParam;
  [field: string]: unknown;
}

export interface SessionCreateParams {
  agent: AgentParam;
  /** The people in the session. Each MCP tool here runs with its owner's token, for its owner only. */
  participants?: ParticipantParam<SessionTool>[];
  /** Items that seed the transcript, stored with `imported: true`. */
  items?: InputItem[];
  /** A spending limit, in the unit of `usage.cost`. */
  budget?: { limit: number };
  metadata?: JsonObject;
  [field: string]: unknown;
}

export interface SessionUpdateParams {
  /** Replaces the agent as a whole, its tools and their tokens included. */
  agent?: AgentParam;
  /** A new limit, or null to remove it. */
  budget?: { limit: number } | null;
  /** Replaces the metadata as a whole. */
  metadata?: JsonObject;
  [field: string]: unknown;
}

/** A participant as a whole: a PUT adds them or replaces everything about them. */
export type ParticipantPutParams = Omit<ParticipantParam<SessionTool>, "id"> & { [field: string]: unknown };

/** A person's message. Rally decides whether it is for the agent, unless `reply` says. */
export interface InputMessageEvent {
  type: "session.input.message";
  /** A client event id. A repeated id is stored once, so a retried post is safe. */
  id?: string;
  /** The participant who wrote it. Omit for a message from the developer. */
  author?: string;
  content: string | InputContent[];
  /** `always` and `never` decide without asking the addressing model. */
  reply?: AddressingMode;
  /** `steer` joins the turn running for this author, at its next step. */
  delivery?: "queue" | "steer";
  [field: string]: unknown;
}

/** The result of a function call the session handed to the developer. */
export interface ToolResultEvent {
  type: "session.input.tool_result";
  id?: string;
  call_id: string;
  output: string | InputContent[];
  is_error?: boolean;
  [field: string]: unknown;
}

/** Starts a turn now for the author of a message, overriding a `rally:no_reply`. */
export interface RespondEvent {
  type: "session.input.respond";
  id?: string;
  /** Default: the newest message from a person. */
  message_id?: string;
  [field: string]: unknown;
}

/** Stops the running turn, or the named one. */
export interface CancelEvent {
  type: "session.input.cancel";
  id?: string;
  turn_id?: string;
  [field: string]: unknown;
}

export type ClientEvent = InputMessageEvent | ToolResultEvent | RespondEvent | CancelEvent;

export interface EventCreateParams {
  events: ClientEvent[];
}

export interface EventListParams {
  /** Return events with a sequence greater than this. Default: from the start. */
  after?: number;
  /** At most this many. Default: 500; `has_more` says whether more follow. */
  limit?: number;
}

// Objects

export type SessionStatus = "idle" | "in_progress" | "requires_action" | "budget_reached" | "failed";

/** The agent as a session returns it: MCP tokens are never returned. */
export interface Agent {
  model: string;
  instructions?: string;
  tools?: SessionToolView[];
  addressing?: AddressingParam;
  [field: string]: unknown;
}

export interface Participant {
  id: string;
  object: "session.participant";
  name: string;
  instructions?: string;
  tools: SessionToolView[];
  metadata: JsonObject;
}

export interface Session {
  id: string;
  object: "session";
  status: SessionStatus;
  agent: Agent;
  participants: Participant[];
  budget: { limit: number; used: number } | null;
  usage: { cost: number; by_participant: Record<string, number> };
  /** The sequence of the newest stored event. */
  last_sequence: number;
  metadata: JsonObject;
  created_at: number;
}

/**
 * A session after an update, with the events the update stored. A raised
 * budget can start a queued turn there: its events, and any error that
 * stopped it, are only in this reply.
 */
export interface SessionUpdated extends Session {
  events: SessionEvent[];
}

export interface SessionDeleted {
  id: string;
  object: "session.deleted";
  deleted: true;
}

/** A participant after a PUT, with the events the change stored. */
export interface ParticipantPut extends Participant {
  events: SessionEvent[];
}

export interface ParticipantDeleted {
  id: string;
  object: "session.participant.deleted";
  deleted: true;
  events: SessionEvent[];
}

/** The events a non-streamed post stored, in order. */
export interface EventList {
  object: "list";
  data: SessionEvent[];
}

/** One page of a session's stored events. */
export interface EventPage {
  object: "list";
  data: StoredEvent[];
  /** The sequence to pass as `after` for the next page. */
  last_sequence: number;
  has_more: boolean;
}

// Events

/** What every stored event carries. */
interface StoredEventBase {
  id: string;
  /** The event's place in the session's log, counting from 1. */
  sequence: number;
  turn_id: string | null;
  created_at: number;
}

/** A transcript item. `turn_id` is null for a person's message and for `rally:no_reply`. */
export interface ItemDoneEvent extends StoredEventBase {
  type: "session.item.done";
  item: InputMessage | OutputItem | FunctionCallOutput;
  /** On a person's message: whether it was for the agent, and who decided. */
  addressing?: AddressingResult;
}

export interface TurnQueuedEvent extends StoredEventBase {
  type: "session.turn.queued";
  on_behalf_of: string | null;
  message_id: string | null;
  /** The turn it waits behind. */
  behind: string | null;
}

/** A turn started running. */
export interface TurnCreatedEvent extends StoredEventBase {
  type: "session.turn.created";
  on_behalf_of: string | null;
  message_id: string | null;
}

/** A turn's usage, charged to the participant it acted for. */
export interface TurnUsage {
  cost: number;
  input_tokens: number;
  output_tokens: number;
  participant?: string | null;
}

export interface TurnCompletedEvent extends StoredEventBase {
  type: "session.turn.completed";
  usage: TurnUsage;
  incomplete_details?: { reason: string };
}

export interface TurnFailedEvent extends StoredEventBase {
  type: "session.turn.failed";
  usage: TurnUsage;
  error: { code: string; message: string };
}

export interface TurnCancelledEvent extends StoredEventBase {
  type: "session.turn.cancelled";
  usage: TurnUsage;
}

/** A turn whose request went away. `call_ids` are MCP calls whose outcome is unknown. */
export interface TurnInterruptedEvent extends StoredEventBase {
  type: "session.turn.interrupted";
  usage: TurnUsage;
  call_ids: string[];
}

/** The session's status changed. */
export interface SessionStatusEvent extends StoredEventBase {
  type: "session.idle" | "session.in_progress" | "session.budget_reached" | "session.failed";
}

/** The turn waits on the developer for these function calls' results. */
export interface RequiresActionEvent extends StoredEventBase {
  type: "session.requires_action";
  call_ids: { call_id: string; expires_at: number }[];
}

export interface ToolResultRejectedEvent extends StoredEventBase {
  type: "session.tool_result.rejected";
  call_id: string;
  reason: "overtime" | "not_waiting";
}

export interface ParticipantEvent extends StoredEventBase {
  type: "session.participant.joined" | "session.participant.updated";
  /** The participant as stored, without tokens. */
  participant: { id: string; name: string; instructions: string | null; tools: SessionToolView[]; metadata: JsonObject };
}

export interface ParticipantLeftEvent extends StoredEventBase {
  type: "session.participant.left";
  participant: { id: string };
}

/** An MCP server refused a token. `participant_id` is null for the agent's shared token. */
export interface CredentialRejectedEvent extends StoredEventBase {
  type: "session.credential.rejected";
  participant_id: string | null;
  server_label: string;
}

/** A steer from someone other than the acting participant was queued as a new turn instead. */
export interface MessageRequeuedEvent extends StoredEventBase {
  type: "session.message.requeued";
  message_id: string;
}

/** An event in the session's log. */
export type StoredEvent =
  | ItemDoneEvent
  | TurnQueuedEvent
  | TurnCreatedEvent
  | TurnCompletedEvent
  | TurnFailedEvent
  | TurnCancelledEvent
  | TurnInterruptedEvent
  | SessionStatusEvent
  | RequiresActionEvent
  | ToolResultRejectedEvent
  | ParticipantEvent
  | ParticipantLeftEvent
  | CredentialRejectedEvent
  | MessageRequeuedEvent;

/** An agent item started. Sent only while streaming the request that runs the turn; not stored. */
export interface ItemAddedEvent {
  type: "session.item.added";
  turn_id: string;
  item: OutputItem;
}

/** A piece of the agent's text. Sent only while streaming the request that runs the turn; not stored. */
export interface TurnOutputTextDeltaEvent {
  type: "session.turn.output_text.delta";
  turn_id: string;
  item_id: string;
  delta: string;
}

/**
 * A failure after Rally accepted the post, such as the model's provider
 * failing. Not stored. A non-streamed post returns it in its list, after the
 * events stored before the failure; a streamed one raises it as a RallyError
 * carrying its code instead of yielding it.
 */
export interface SessionErrorEvent {
  type: "error";
  error: { code: string; message: string };
}

/** An event a post returns. */
export type SessionEvent = StoredEvent | ItemAddedEvent | TurnOutputTextDeltaEvent | SessionErrorEvent;

/**
 * The events with ids filled in where the caller left them out, so a retried
 * post is stored once. Used only when retries are on: otherwise the request
 * goes as the caller wrote it.
 */
function withClientIds(events: readonly ClientEvent[]): ClientEvent[] {
  return events.map((event) => (event.id === undefined ? { ...event, id: crypto.randomUUID() } : event));
}

/** `/v1/sessions/{id}/participants`. */
export class Participants {
  /** @internal */
  constructor(private readonly transport: Transport) {}

  /** Adds a participant, or replaces one as a whole: name, instructions, tools and tokens. */
  put(sessionId: string, participantId: string, body: ParticipantPutParams, options?: RequestOptions): Promise<ParticipantPut> {
    return requestJSON(this.transport, { method: "PUT", path: route`/v1/sessions/${sessionId}/participants/${participantId}`, body, options });
  }

  /** Removes a participant and their tokens, and cancels any turn acting for them. */
  delete(sessionId: string, participantId: string, options?: RequestOptions): Promise<ParticipantDeleted> {
    return requestJSON(this.transport, { method: "DELETE", path: route`/v1/sessions/${sessionId}/participants/${participantId}`, options });
  }
}

/** `/v1/sessions/{id}/events`. */
export class Events {
  /** @internal */
  constructor(private readonly transport: Transport) {}

  /**
   * Posts events and waits for the turn they start to end or to need a
   * function result; a turn queued behind another returns at once with
   * `session.turn.queued`. Resolves to every event the request stored.
   */
  create(sessionId: string, body: EventCreateParams, options?: RequestOptions): Promise<EventList> {
    return requestJSON(this.transport, { method: "POST", path: route`/v1/sessions/${sessionId}/events`, body: this.body(body, options), options });
  }

  /**
   * Posts events and streams what they cause as it happens: the stored events,
   * and while a turn runs here, `session.item.added` and text deltas.
   */
  stream(sessionId: string, body: EventCreateParams, options?: RequestOptions): Promise<Stream<SessionEvent>> {
    return requestStream<SessionEvent>(
      this.transport,
      { method: "POST", path: route`/v1/sessions/${sessionId}/events`, body: this.body(body, options), options },
      { terminal: null },
    );
  }

  /**
   * Lists stored events after a sequence, oldest first. Await it for one
   * page, or read it with `for await` for every event to the end of the log:
   *
   * ```ts
   * for await (const event of rally.sessions.events.list(session.id)) console.log(event.sequence, event.type);
   * ```
   */
  list(sessionId: string, query: EventListParams = {}, options?: RequestOptions): PagePromise<EventPage, StoredEvent> {
    const page = (after: number | undefined): Promise<EventPage> =>
      requestJSON(this.transport, { method: "GET", path: route`/v1/sessions/${sessionId}/events`, query: { after, limit: query.limit }, options });
    return new PagePromise(page(query.after), async function* (first) {
      for (let current = await first; ; current = await page(current.last_sequence)) {
        yield* current.data;
        // An empty page has nothing to read on from: with `limit: 0` it would be asked for again forever.
        if (!current.has_more || current.data.length === 0) return;
      }
    });
  }

  private body(body: EventCreateParams, options: RequestOptions | undefined): EventCreateParams {
    return retriesFor(this.transport, options) > 0 ? { ...body, events: withClientIds(body.events) } : body;
  }
}

/** `/v1/sessions`: the stateful shape. */
export class Sessions {
  readonly participants: Participants;
  readonly events: Events;

  /** @internal */
  constructor(private readonly transport: Transport) {
    this.participants = new Participants(transport);
    this.events = new Events(transport);
  }

  /**
   * Creates a session. It is never retried, whatever `maxRetries` says: Rally
   * cannot tell a repeat from a new request, so a retry after a lost answer
   * would create a second session.
   */
  create(body: SessionCreateParams, options?: RequestOptions): Promise<Session> {
    return requestJSON(this.transport, { method: "POST", path: "/v1/sessions", body, options: { ...options, maxRetries: 0 } });
  }

  retrieve(sessionId: string, options?: RequestOptions): Promise<Session> {
    return requestJSON(this.transport, { method: "GET", path: route`/v1/sessions/${sessionId}`, options });
  }

  /** Changes the agent, budget or metadata. Each given field replaces the stored one. */
  update(sessionId: string, body: SessionUpdateParams, options?: RequestOptions): Promise<SessionUpdated> {
    return requestJSON(this.transport, { method: "POST", path: route`/v1/sessions/${sessionId}`, body, options });
  }

  delete(sessionId: string, options?: RequestOptions): Promise<SessionDeleted> {
    return requestJSON(this.transport, { method: "DELETE", path: route`/v1/sessions/${sessionId}`, options });
  }
}
