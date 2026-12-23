import type { AddressingMode, ClientEvent, Item, NoReplyReason } from "@rally/contracts";
import { PostEventsSchema } from "@rally/contracts";
import { decideAddressing } from "../addressing";
import { createCodeRunner } from "../code-mode/runner";
import type { RequestContext } from "../context";
import { readJson, recordUsage } from "../context";
import { RallyError, fromZodError, invalidField } from "../errors";
import { mintId } from "../ids";
import { costToMicro } from "../money";
import { isUserMessage } from "../room";
import type { AppendEntry, AppendResult, Lease, LoadedSession, Repair, SessionStore, TurnRecord } from "../store/types";
import { FUNCTION_RESULT_WAIT_MS } from "../store/types";
import { refusalMessage, refusalOutput } from "../tools";
import { EventSink } from "./sink";
import type { ToolListing, TurnState } from "./turn";
import { carryTurns, startToolListing, stateFromLoaded } from "./turn";

/**
 * `POST /v1/sessions/{id}/events`: load, repair, decide, write, then run
 * whatever turn this request now holds (design, "How a session request runs").
 */
export async function handleEvents(
  request: Request,
  sessionId: string,
  store: SessionStore,
  context: RequestContext,
): Promise<Response> {
  const parsed = PostEventsSchema.safeParse(await readJson(request));
  if (!parsed.success) throw fromZodError(parsed.error);
  const events = parsed.data.events;
  const accountId = context.caller.accountId;

  // 1. Load, with which of the request's client ids are stored: a retry's
  // messages were judged by its first attempt and are dropped at the write.
  const clientIds = events.map((event) => event.id).filter((id): id is string => typeof id === "string");
  const loaded = await store.load(accountId, sessionId, clientIds);
  if (!loaded) throw new RallyError(404, "session_not_found", "No session with this id exists for this account.");
  const stored = new Set(loaded.storedClientIds);
  // The MCP servers whose tools are not cached are listed now, beside the
  // decision and the write rather than after them; the turn this request
  // runs reads the lists, and each is cached for later turns either way.
  const listing = loaded.credentials.some((credential) => credential.toolList === null)
    ? startToolListing({ context, store, sessionId, credentials: loaded.credentials, signal: context.signal })
    : null;
  if (listing) context.waitUntil(listing.done);

  // 2. Repair, without writing.
  const repair = findRepair(loaded);
  const overtime = new Set(repair.overtimeCalls?.map((call) => call.callId));

  const participantIds = new Set(loaded.participants.map((participant) => participant.id));
  events.forEach((event, index) => {
    if (event.type === "session.input.message" && event.author !== undefined && !participantIds.has(event.author)) {
      throw invalidField(`events[${index}].author`, "is not a participant of this session.", "unknown_participant");
    }
  });

  // 3. Decide addressing for the request's messages, in one call. A session
  // at its budget answers none of them, so it pays for no decision.
  const agent = loaded.session.agent as { addressing?: { mode?: AddressingMode; model?: string; agent_name?: string } };
  const defaultMode: AddressingMode = agent.addressing?.mode ?? (loaded.participants.length >= 2 ? "auto" : "always");
  const { budgetLimitMicro, usageCostMicro } = loaded.session;
  const atBudget = (costMicro: number) => loaded.session.status === "budget_reached" || (budgetLimitMicro !== null && usageCostMicro + costMicro >= budgetLimitMicro);
  const transcript: Item[] = loaded.items.map(({ sequence: _sequence, ...item }) => item);
  const messages: { event: Extract<ClientEvent, { type: "session.input.message" }>; item: Item; index: number; steers: boolean }[] = [];
  for (const event of events) {
    if (event.type !== "session.input.message") continue;
    const item: Item = {
      type: "message",
      role: "user",
      id: mintId("msg"),
      status: "completed",
      content: event.content,
      ...(event.author !== undefined ? { author: event.author } : {}),
    };
    // Whether a steer joins the running turn is decided by the store, under
    // its lock: the holder this load saw may have ended. A steer is for the
    // agent, so it is not judged; queued instead, it is answered.
    const steers = event.delivery === "steer" && (event.reply ?? defaultMode) !== "never";
    transcript.push(item);
    messages.push({ event, item, index: transcript.length - 1, steers });
  }
  const judged = atBudget(0)
    ? []
    : messages.filter((message) => !message.steers && (message.event.reply ?? defaultMode) === "auto" && !(message.event.id !== undefined && stored.has(message.event.id)));
  const outcome = await decideAddressing({
    upstream: context.upstream,
    mode: judged.length > 0 ? "auto" : "always",
    model: agent.addressing?.model,
    agentName: agent.addressing?.agent_name,
    participants: loaded.participants,
    items: transcript,
    messages: judged.map((message) => ({ item: message.item, index: message.index })),
    signal: context.signal,
  });
  let decisionCostMicro = 0;
  // The decision call can be the one that spends the account's last credit:
  // then no turn starts and the queue waits, as when a turn's call does it.
  let outOfCredit = false;
  if (judged.length > 0 && outcome.source !== "forced" && outcome.model) {
    decisionCostMicro = costToMicro(outcome.cost);
    outOfCredit = "stop" === await recordUsage(context, {
      kind: "decision",
      model: outcome.model,
      cost: outcome.cost,
      costMissing: outcome.costMissing,
      inputTokens: outcome.inputTokens,
      outputTokens: outcome.outputTokens,
      participant: null,
      sessionId,
    });
  }

  // 4. Write: one transaction for the repair, the events, the decisions and the turns.
  const budgetReached = atBudget(decisionCostMicro);
  const entries: AppendEntry[] = [];
  const newTurns = new Map<string, TurnRecord>();
  const answered = new Map<string, { output: unknown; isError: boolean }>();
  // A message's own turn takes its sequence once the write has given it one
  // (`grantedState`); a respond's comes after every message stored so far.
  const newTurn = (onBehalfOf: string | null, messageId: string | null, messageSequence = 0) => {
    const turn: TurnRecord = {
      id: mintId("turn"),
      status: "queued",
      onBehalfOf,
      messageId,
      messageSequence,
      agent: loaded.session.agent,
      usage: { cost: 0, input_tokens: 0, output_tokens: 0 },
      cancelRequested: false,
    };
    newTurns.set(turn.id, turn);
    return { id: turn.id, onBehalfOf, messageId, agent: loaded.session.agent };
  };
  let messageIndex = 0;
  for (const [index, event] of events.entries()) {
    const clientId = event.id;
    switch (event.type) {
      case "session.input.message": {
        const message = messages[messageIndex++]!;
        const position = judged.indexOf(message);
        const mode = message.event.reply ?? defaultMode;
        // A message in auto mode that nobody judged (the session is at its
        // budget) carries no addressing: no decision was made about it. A
        // steer is for the agent by its delivery.
        const decision = position !== -1
          ? { decision: outcome.decisions[position]!, source: outcome.source, ...(outcome.model ? { model: outcome.model } : {}) }
          : mode === "auto" && !message.steers
            ? null
            : { decision: mode === "never" ? "people" : "agent", source: "forced" as const };
        const replies = position === -1 ? mode !== "never" : outcome.replies[position]!;
        const entry: AppendEntry = {
          clientId,
          events: [{ type: "session.item.done", turn_id: null, item: message.item, ...(decision ? { addressing: decision } : {}) }],
        };
        if (!replies || budgetReached || outOfCredit) {
          const reason: NoReplyReason = !replies
            ? decision?.source === "forced" ? "forced" : decision?.decision === "unclear" ? "unclear" : "people"
            : budgetReached ? "budget_reached" : "insufficient_credits";
          entry.events.push({
            type: "session.item.done",
            turn_id: null,
            item: { type: "rally:no_reply", id: mintId("nr"), message_id: message.item.id, reason },
          });
        } else {
          entry.turn = newTurn(event.author ?? null, String(message.item.id));
          if (message.steers) {
            // Stored in place of the events above when the store finds the
            // author's turn running: it joins that turn at its next step.
            entry.steer = {
              author: event.author ?? null,
              events: [{ type: "session.item.done", turn_id: null, item: { ...message.item, delivery: "steer" } }],
            };
            entry.events.push({ type: "session.message.requeued", turn_id: entry.turn.id, message_id: message.item.id });
          }
        }
        entries.push(entry);
        break;
      }
      case "session.input.tool_result": {
        // A call id can name an answered call and a waiting one in the same
        // turn, when the upstream reused it: the waiting one is meant.
        const named = loaded.pendingCalls.filter((candidate) => candidate.callId === event.call_id);
        const call = named.find((candidate) => candidate.status === "waiting") ?? named.at(-1);
        if (call && (overtime.has(call.callId) || call.status === "overtime")) {
          entries.push({ clientId, events: [{ type: "session.tool_result.rejected", turn_id: call.turnId, call_id: call.callId, reason: "overtime" }] });
          break;
        }
        if (!call || call.status !== "waiting" || answered.has(call.callId)) {
          entries.push({ clientId, events: [{ type: "session.tool_result.rejected", turn_id: call?.turnId ?? null, call_id: event.call_id, reason: "not_waiting" }] });
          break;
        }
        answered.set(call.callId, { output: event.output, isError: event.is_error === true });
        entries.push({
          clientId,
          answer: { callId: call.callId, output: event.output, isError: event.is_error === true },
          events: [{
            type: "session.item.done",
            turn_id: call.turnId,
            item: {
              type: "function_call_output",
              id: mintId("fco"),
              call_id: call.callId,
              output: event.output,
              ...(event.is_error ? { is_error: true } : {}),
              ...(call.parentId ? { parent_id: call.parentId } : {}),
            },
          }],
        });
        break;
      }
      case "session.input.respond": {
        // The newest message before it: one sent after it in this request gets its own turn.
        const later = messages.find((message) => events.indexOf(message.event) > index);
        const target = transcript.slice(0, later?.index).findLast((item) => isUserMessage(item) && (event.message_id === undefined || item.id === event.message_id));
        if (event.message_id !== undefined && !target) {
          throw invalidField(`events[${index}].message_id`, "is not a message in this session.", "unknown_message");
        }
        const author = typeof target?.author === "string" ? target.author : null;
        const targetId = typeof target?.id === "string" ? target.id : null;
        // At the budget or out of credit, a respond is answered as a message is: no turn would ever run.
        if (budgetReached || outOfCredit) {
          entries.push({
            clientId,
            events: [{
              type: "session.item.done",
              turn_id: null,
              item: { type: "rally:no_reply", id: mintId("nr"), message_id: targetId, reason: budgetReached ? "budget_reached" : "insufficient_credits" },
            }],
          });
          break;
        }
        // Stored with no event: the store keeps its client id, so a retry starts no second turn.
        entries.push({ clientId, events: [], turn: newTurn(author, targetId, Infinity) });
        break;
      }
      case "session.input.cancel": {
        // Without a turn id, the store cancels whichever turn holds the session when it writes.
        entries.push({ clientId, events: [], cancel: { turnId: event.turn_id ?? null } });
        break;
      }
    }
  }
  const result = await store.append(accountId, sessionId, {
    entries,
    repair,
    schedule: !outOfCredit,
    ...(decisionCostMicro > 0 ? { addCost: { costMicro: decisionCostMicro, participant: null } } : {}),
  });
  if (!result.written) throw new RallyError(404, "session_not_found", "No session with this id exists for this account.");

  // 5 to 7. Run what this request now holds, streaming or collected.
  const streaming = (request.headers.get("accept") ?? "").includes("text/event-stream");
  const sink = new EventSink(streaming, context.signal);
  const work = async () => {
    await sink.stored(result.events);
    if (!result.granted) return;
    // Another request wrote between this one's load and its write, or queued
    // the granted turn: the load is stale, so the turn runs from a fresh one.
    const contended = result.events[0]?.sequence !== loaded.session.lastSequence + 1;
    const state = contended ? null : grantedState(loaded, result, newTurns, answered, overtime, repair);
    if (state) await carryTurns({ context, store, sessionId, sink }, result.granted, state, codeRunnerFor(context), listing);
    else await runGranted(context, store, sessionId, sink, result.granted, listing);
  };
  if (!streaming) {
    // Events already stored are answered either way, followed by the error, as a stream sends them.
    await work().catch((error: unknown) => sink.failed(error));
    return sink.json();
  }
  context.waitUntil((async () => {
    try {
      await work();
    } catch (error) {
      await sink.failed(error);
    } finally {
      await sink.close();
    }
  })());
  return sink.response;
}

function codeRunnerFor(context: RequestContext) {
  const loader = context.config.codeLoader?.(context.env);
  return loader ? createCodeRunner(loader) : null;
}

/**
 * Runs a turn a write handed this request, from a fresh load: for a write
 * whose caller's own load cannot describe the turn (a session update, a
 * participant leaving, a contended events request). One read, off the
 * uncontended path.
 */
export async function runGranted(
  context: RequestContext,
  store: SessionStore,
  sessionId: string,
  sink: EventSink,
  granted: Lease,
  listing: ToolListing | null = null,
): Promise<void> {
  const loaded = await store.load(context.caller.accountId, sessionId);
  if (!loaded?.holder || loaded.holder.id !== granted.turnId) return;
  await carryTurns({ context, store, sessionId, sink }, granted, stateFromLoaded(loaded, loaded.holder), codeRunnerFor(context), listing);
}

/** What time has settled since the session was last written (design step 2). */
function findRepair(loaded: LoadedSession): Repair {
  const repair: Repair = {};
  const { holder, session, now } = loaded;
  if (holder?.status === "in_progress" && (session.leaseExpiresAt ?? 0) <= now) {
    repair.interruptTurnId = holder.id;
  }
  const names = new Map(loaded.participants.map((participant) => [participant.id, participant.name]));
  const overtime = loaded.pendingCalls.filter((call) => call.status === "waiting" && now - call.emittedAt > FUNCTION_RESULT_WAIT_MS);
  if (overtime.length > 0) {
    repair.overtimeCalls = overtime.map((call) => ({
      callId: call.callId,
      output: refusalOutput(
        "tool_result_not_received",
        refusalMessage("tool_result_not_received", { tool: call.name, speaker: call.onBehalfOf === null ? null : names.get(call.onBehalfOf) ?? call.onBehalfOf }),
      ),
    }));
  }
  return repair;
}

/**
 * The state the granted turn runs against, built from the one load and what
 * the one write stored, so a turn costs one read and one write before the
 * model is called (acceptance 9).
 */
function grantedState(
  loaded: LoadedSession,
  result: AppendResult,
  newTurns: Map<string, TurnRecord>,
  answered: Map<string, { output: unknown; isError: boolean }>,
  overtime: Set<string>,
  repair: Repair,
): TurnState | null {
  const turnId = result.granted!.turnId;
  const known = loaded.holder?.id === turnId ? loaded.holder : loaded.queued.find((turn) => turn.id === turnId) ?? newTurns.get(turnId);
  if (!known) return null;
  const items = [...loaded.items];
  const turnStarts = [...loaded.turnStarts];
  const requeued = [...loaded.requeued];
  // The turns waiting behind the granted one: those loaded, and those this write queued and did not cancel.
  const queued = new Map<string, Pick<TurnRecord, "id" | "messageId" | "messageSequence">>([...loaded.queued, ...newTurns.values()].map((turn) => [turn.id, turn]));
  const turns = new Map(queued);
  for (const event of result.events) {
    if (event.type === "session.item.done" && event.item) {
      const item = event.item as Item;
      items.push({ ...item, sequence: event.sequence, turn_id: event.turn_id });
      for (const turn of newTurns.values()) if (turn.messageId === item.id && turn.messageSequence === 0) turn.messageSequence = event.sequence;
    } else if (event.type === "session.turn.created") {
      turnStarts.push({ turnId: String(event.turn_id), sequence: event.sequence, messageId: typeof event.message_id === "string" ? event.message_id : null, messageSequence: turns.get(String(event.turn_id))?.messageSequence ?? 0 });
    } else if (event.type === "session.message.requeued") {
      const id = String(event.turn_id);
      requeued.push({ messageId: String(event.message_id), turnId: id });
      // The repair of a dead turn queues one of its own. Its steers are known by turn id, so its place in the queue is not needed.
      if (!queued.has(id)) queued.set(id, { id, messageId: String(event.message_id), messageSequence: 0 });
    } else if (event.type === "session.turn.cancelled") {
      queued.delete(String(event.turn_id));
    }
  }
  queued.delete(turnId);
  const overtimeOutputs = new Map(repair.overtimeCalls?.map((call) => [call.callId, call.output]));
  const pendingCalls = loaded.pendingCalls.map((call) => {
    if (call.status !== "waiting") return call;
    const answer = answered.get(call.callId);
    if (answer) return { ...call, status: "answered" as const, output: answer.output, isError: answer.isError };
    if (overtime.has(call.callId)) return { ...call, status: "overtime" as const, output: overtimeOutputs.get(call.callId), isError: true };
    return call;
  });
  const lastSequence = result.events.reduce((highest, event) => Math.max(highest, event.sequence), loaded.session.lastSequence);
  return {
    // The write's own total: a decision it paid for can be what reached the budget.
    session: { ...loaded.session, usageCostMicro: result.usageTotalMicro, budgetLimitMicro: result.budgetLimitMicro },
    participants: loaded.participants,
    credentials: loaded.credentials,
    items,
    turnStarts,
    requeued,
    queued: [...queued.values()].map((turn) => ({ turnId: turn.id, messageId: turn.messageId, messageSequence: turn.messageSequence })),
    turn: { ...known, status: "in_progress" },
    pendingCalls: pendingCalls.filter((call) => call.turnId === turnId),
    receipts: loaded.holder?.id === turnId ? loaded.receipts : [],
    lastSequence,
  };
}
