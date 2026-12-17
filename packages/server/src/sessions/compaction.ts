import type { Item } from "@rally/contracts";
import { splitForCompaction, transcriptText, writeSummary } from "../compact";
import { encodeCompaction } from "../compaction-codec";
import type { RequestContext } from "../context";
import { recordUsage } from "../context";
import { UpstreamError, logIfUnexpected, logUnexpectedError } from "../errors";
import { mintId } from "../ids";
import { costToMicro } from "../money";
import type { AppendInput, CompactionEvent, SessionStore } from "../store/types";
import type { ContextLengthSkip } from "../upstream";

/** What a turn hands to compaction once it has been released. */
export interface SessionCompaction {
  context: RequestContext;
  store: SessionStore;
  sessionId: string;
  turnId: string;
  /** The agent's model: its context window is the measure, and it writes the summary. */
  model: string;
  instructions: string | undefined;
  /** The tokens of the turn's last model call: what the next call carries at least. */
  lastCall: { input_tokens: number; output_tokens: number };
  /** The model's context window, looked up while the turn ran. */
  window: Promise<{ tokens: number } | { skipped: ContextLengthSkip; status?: number }>;
  /** The turn's acting participant: the summary is metered to them, as the turn's calls were. */
  participant: string | null;
}

/**
 * Compacts the session when the turn's last model call came past
 * `compactAt` of the model's context window (design, "Sessions compact").
 * It runs after the turn's release, under `waitUntil`: the turn's end and the
 * next queued turn do not wait on it. With no lease to fence the write, the
 * summary is written only if the session's latest compaction is still the
 * one its read saw (`ifLatestCompaction`), so of two that overlap, the first
 * written wins. A missing window, a failed or superseded summary, or nothing
 * to summarize leaves the transcript as it was; each is logged by a code,
 * never by a model id or the upstream's prose. On Workers, `waitUntil` lasts
 * 30 seconds after the response: a summary cut off there is charged by the
 * upstream, not written, and tried again by the next turn past the share.
 */
export async function compactIfDue(run: SessionCompaction): Promise<void> {
  const share = run.context.config.compactAt;
  if (share === undefined) return;
  const window = await run.window;
  if ("skipped" in window) {
    console.warn(JSON.stringify({ event: "rally_compaction_skipped", reason: window.skipped, ...(window.status ? { status: window.status } : {}) }));
    return;
  }
  if (run.lastCall.input_tokens + run.lastCall.output_tokens <= share * window.tokens) return;

  // A fresh read: the turn's answer, messages others stored meanwhile, and
  // the turns still owed an answer.
  const accountId = run.context.caller.accountId;
  const loaded = await run.store.load(accountId, run.sessionId);
  if (!loaded) return;
  const latest = loaded.items[0]?.type === "compaction" ? loaded.items[0].sequence : null;
  // Owed: each queued turn's message, and the holder's, which may have been
  // handed the session at this turn's release and still be answering it.
  const owing = loaded.holder ? [loaded.holder, ...loaded.queued] : loaded.queued;
  const owed = new Set(owing.map((turn) => turn.messageId).filter((id): id is string => id !== null));
  const { head, tail } = sessionSplit(loaded.items, owed);
  if (!head.some((item) => item.type !== "compaction")) {
    console.warn(JSON.stringify({ event: "rally_compaction_skipped", reason: "nothing_to_summarize" }));
    return;
  }
  const names = new Map(loaded.participants.map((participant) => [participant.id, participant.name]));
  // A model call like any other: metered once, and owed by the session and the turn's acting participant.
  let costMicro = 0;
  const owe = (event: Omit<AppendInput, "entries" | "addCost"> & { entries?: AppendInput["entries"] } = {}) =>
    run.store.append(accountId, run.sessionId, {
      entries: [],
      ...event,
      ...(costMicro > 0 ? { addCost: { costMicro, participant: run.participant } } : {}),
    });
  let summary: string;
  try {
    const written = await writeSummary({
      upstream: run.context.upstream,
      model: run.model,
      agentInstructions: run.instructions,
      transcript: transcriptText(head.map(({ sequence: _sequence, ...item }) => item), names),
      meter: async (usage, model) => {
        costMicro += costToMicro(usage.cost);
        // The turn is released: a refusal can no longer hold the queue, and the next model call meets it.
        await recordUsage(run.context, {
          kind: "compaction",
          model,
          cost: usage.cost,
          costMissing: usage.cost_missing,
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          participant: run.participant,
          sessionId: run.sessionId,
          turnId: run.turnId,
        }).catch((error: unknown) => logIfUnexpected(error));
      },
    });
    summary = written.summary;
  } catch (error) {
    if (!(error instanceof UpstreamError)) logUnexpectedError(error);
    console.warn(JSON.stringify({ event: "rally_compaction_failed", code: error instanceof UpstreamError ? error.upstreamCode : "internal_error" }));
    if (costMicro > 0) await owe();
    return;
  }
  const event: CompactionEvent = {
    type: "session.compaction",
    turn_id: run.turnId,
    item: { type: "compaction", id: mintId("cmp"), encrypted_content: encodeCompaction(summary) },
    // Everything not summarized stays: the tail, and anything stored after this read.
    from_sequence: tail[0]?.sequence ?? loaded.session.lastSequence + 1,
  };
  const stored = await owe({ entries: [{ events: [event] }], ifLatestCompaction: latest });
  if (!stored.written) {
    // Another compaction was written since this one's read: it stands, and this summary's cost is still owed.
    console.warn(JSON.stringify({ event: "rally_compaction_skipped", reason: "superseded" }));
    if (costMicro > 0) await owe();
  }
}

/**
 * Where a session's compaction cuts. The stateless rule first
 * (`splitForCompaction`: the user messages after the last output item, and
 * any call still waiting). Two session rules then move the cut earlier, never
 * later: a message a queued turn will answer stays, because in a session it
 * can sit before another turn's answer and still be owed; and a function call
 * stays with its output, because the upstream refuses an output whose call it
 * cannot see.
 */
export function sessionSplit<T extends Item & { sequence: number }>(items: readonly T[], owed: ReadonlySet<string>): { head: T[]; tail: T[] } {
  let cut = splitForCompaction(items).head.length;
  const firstOwed = items.findIndex((item) => owed.has(String(item.id)));
  if (firstOwed !== -1 && firstOwed < cut) cut = firstOwed;
  // Each output paired with the latest unpaired call of its id: an upstream may reuse a call id.
  const pairs: [number, number][] = [];
  const open = new Map<string, number[]>();
  items.forEach((item, index) => {
    if (item.type === "function_call") {
      const id = String(item.call_id);
      open.set(id, [...(open.get(id) ?? []), index]);
    } else if (item.type === "function_call_output") {
      const call = open.get(String(item.call_id))?.pop();
      if (call !== undefined) pairs.push([call, index]);
    }
  });
  for (let moved = true; moved;) {
    moved = false;
    for (const [call, output] of pairs) {
      if (call < cut && output >= cut) {
        cut = call;
        moved = true;
      }
    }
  }
  return { head: items.slice(0, cut), tail: items.slice(cut) };
}
