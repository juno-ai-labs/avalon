import type { AddressingMode, ClientEvent, Item } from "@rally/contracts";
import { PostEventsSchema } from "@rally/contracts";
import { decideAddressing } from "../addressing";
import { createCodeRunner } from "../code-mode/runner";
import type { RequestContext } from "../context";
import { readJson, recordUsage } from "../context";
import { RallyError, fromZodError, invalidField } from "../errors";
import { mintId } from "../ids";
import { isUserMessage } from "../room";
import type { AppendEntry, LoadedSession, Repair, SessionStore, TurnRecord } from "../store/types";
import { refusalMessage, refusalOutput } from "../tools";
import { EventSink } from "./sink";
import type { TurnState } from "./turn";
import { carryTurns } from "./turn";

/** How long Rally waits for a function result (settled 2026-12-17). */
export const FUNCTION_RESULT_WAIT_MS = 60_000;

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

  // 1. Load.
  const loaded = await store.load(accountId, sessionId);
  if (!loaded) throw new RallyError(404, "session_not_found", "No session with this id exists for this account.");

  // 2. Repair, without writing.
  const repair = findRepair(loaded);
  const overtime = new Set(repair.overtimeCalls?.map((call) => call.callId));

  const participantIds = new Set(loaded.participants.map((participant) => participant.id));
  events.forEach((event, index) => {
    if (event.type === "session.input.message" && event.author !== undefined && !participantIds.has(event.author)) {
      throw invalidField(`events[${index}].author`, "is not a participant of this session.", "unknown_participant");
    }
  });

  // 3. Decide addressing for the request's messages, in one call.
  const agent = loaded.session.agent as { addressing?: { mode?: AddressingMode; model?: string; agent_name?: string } };
  const defaultMode: AddressingMode = agent.addressing?.mode ?? (loaded.participants.length >= 2 ? "auto" : "always");
  const holder = repair.interruptTurnId ? null : loaded.holder;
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
    const steers = event.delivery === "steer" && holder?.status === "in_progress" && holder.onBehalfOf === (event.author ?? null);
    if (steers) item.delivery = "steer";
    transcript.push(item);
    messages.push({ event, item, index: transcript.length - 1, steers });
  }
  const judged = messages.filter((message) => !message.steers && (message.event.reply ?? defaultMode) === "auto");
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
  let decisionCost = 0;
  if (judged.length > 0 && outcome.source !== "forced" && outcome.model) {
    decisionCost = outcome.cost;
    await recordUsage(context, {
      kind: "decision",
      model: outcome.model,
      cost: outcome.cost,
      inputTokens: outcome.inputTokens,
      outputTokens: outcome.outputTokens,
      participant: null,
      sessionId,
    });
  }

  // 4. Write: one transaction for the repair, the events, the decisions and the turns.
  const budgetReached = loaded.session.status === "budget_reached"
    || (loaded.session.budgetLimit !== null && loaded.session.usageCost >= loaded.session.budgetLimit);
  const entries: AppendEntry[] = [];
  const newTurns = new Map<string, TurnRecord>();
  const answered = new Map<string, { output: unknown; isError: boolean }>();
  const newTurn = (onBehalfOf: string | null, messageId: string | null) => {
    const turn: TurnRecord = {
      id: mintId("turn"),
      status: "queued",
      onBehalfOf,
      messageId,
      messageSequence: 0,
      agent: loaded.session.agent,
      usage: { cost: 0, input_tokens: 0, output_tokens: 0 },
      cancelRequested: false,
    };
    newTurns.set(turn.id, turn);
    return { id: turn.id, onBehalfOf, messageId, agent: loaded.session.agent };
  };
  let messageIndex = 0;
  for (const event of events) {
    const clientId = event.id;
    switch (event.type) {
      case "session.input.message": {
        const message = messages[messageIndex++]!;
        const position = judged.indexOf(message);
        const mode = message.event.reply ?? defaultMode;
        const decision = position === -1
          ? { decision: mode === "never" ? "people" : "agent", source: "forced" as const }
          : { decision: outcome.decisions[position]!, source: outcome.source, ...(outcome.model ? { model: outcome.model } : {}) };
        const replies = message.steers ? false : position === -1 ? mode !== "never" : outcome.replies[position]!;
        const entry: AppendEntry = {
          clientId,
          events: [{ type: "session.item.done", turn_id: null, item: message.item, ...(message.steers ? {} : { addressing: decision }) }],
        };
        if (message.steers) {
          // Joins the running turn at its next step.
        } else if (!replies || budgetReached) {
          entry.events.push({
            type: "session.item.done",
            turn_id: null,
            item: { type: "rally:no_reply", id: mintId("nr"), message_id: message.item.id, reason: replies ? "budget_reached" : decision.source === "forced" ? "forced" : decision.decision === "unclear" ? "unclear" : "people" },
          });
        } else {
          entry.turn = newTurn(event.author ?? null, String(message.item.id));
          if (event.delivery === "steer") {
            entry.events.push({ type: "session.message.requeued", turn_id: entry.turn.id, message_id: message.item.id });
          }
        }
        entries.push(entry);
        break;
      }
      case "session.input.tool_result": {
        const call = loaded.pendingCalls.find((candidate) => candidate.callId === event.call_id);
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
        const target = event.message_id === undefined
          ? transcript.findLast((item) => isUserMessage(item))
          : transcript.find((item) => item.id === event.message_id);
        if (event.message_id !== undefined && !target) {
          throw invalidField("events.message_id", "is not a message in this session.", "unknown_message");
        }
        const author = typeof target?.author === "string" ? target.author : null;
        entries.push({ clientId, events: [], turn: newTurn(author, typeof target?.id === "string" ? target.id : null) });
        break;
      }
      case "session.input.cancel": {
        const turnId = event.turn_id ?? holder?.id;
        if (turnId) entries.push({ clientId, events: [], cancelTurnId: turnId });
        break;
      }
    }
  }
  const result = await store.append(accountId, sessionId, {
    entries,
    repair,
    schedule: true,
    ...(decisionCost > 0 ? { addCost: { cost: decisionCost, participant: null } } : {}),
  });
  if (!result.written) throw new RallyError(404, "session_not_found", "No session with this id exists for this account.");

  // 5 to 7. Run what this request now holds, streaming or collected.
  const streaming = (request.headers.get("accept") ?? "").includes("text/event-stream");
  const sink = new EventSink(streaming);
  const work = async () => {
    await sink.stored(result.events);
    if (!result.granted) return;
    const state = grantedState(loaded, result, newTurns, answered, overtime, repair);
    if (!state) return;
    const loader = context.config.codeLoader?.(context.env);
    await carryTurns({ context, store, sessionId, sink }, result.granted, state, loader ? createCodeRunner(loader) : null);
  };
  if (!streaming) {
    await work();
    return sink.json();
  }
  void (async () => {
    try {
      await work();
    } catch (error) {
      await sink.failed(error);
    } finally {
      await sink.close();
    }
  })();
  return sink.response;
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
  result: { granted: { turnId: string } | null; events: { type: string; sequence: number; item?: unknown; turn_id: string | null }[] },
  newTurns: Map<string, TurnRecord>,
  answered: Map<string, { output: unknown; isError: boolean }>,
  overtime: Set<string>,
  repair: Repair,
): TurnState | null {
  const turnId = result.granted!.turnId;
  const known = loaded.holder?.id === turnId ? loaded.holder : loaded.queued.find((turn) => turn.id === turnId) ?? newTurns.get(turnId);
  if (!known) return null;
  const items = [...loaded.items];
  for (const event of result.events) {
    if (event.type === "session.item.done" && event.item) {
      items.push({ ...(event.item as Item), sequence: event.sequence, turn_id: event.turn_id });
    }
  }
  const overtimeOutputs = new Map(repair.overtimeCalls?.map((call) => [call.callId, call.output]));
  const pendingCalls = loaded.pendingCalls.map((call) => {
    const answer = answered.get(call.callId);
    if (answer) return { ...call, status: "answered" as const, output: answer.output, isError: answer.isError };
    if (overtime.has(call.callId)) return { ...call, status: "overtime" as const, output: overtimeOutputs.get(call.callId), isError: true };
    return call;
  });
  const lastSequence = result.events.reduce((highest, event) => Math.max(highest, event.sequence), loaded.session.lastSequence);
  return {
    session: loaded.session,
    participants: loaded.participants,
    credentials: loaded.credentials,
    items,
    turn: { ...known, status: "in_progress" },
    pendingCalls: pendingCalls.filter((call) => call.turnId === turnId),
    receipts: loaded.holder?.id === turnId ? loaded.receipts : [],
    lastSequence,
  };
}
