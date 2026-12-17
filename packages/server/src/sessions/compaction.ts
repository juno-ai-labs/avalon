import type { Item } from "@rally/contracts";
import { splitForCompaction, transcriptText, writeSummary } from "../compact";
import { encodeCompaction } from "../compaction-codec";
import type { RequestContext } from "../context";
import { UpstreamError, logUnexpectedError } from "../errors";
import { mintId } from "../ids";
import type { CompactionEvent, SessionStore } from "../store/types";
import type { UpstreamUsage } from "../upstream";

/** What a turn hands to compaction once its answer is complete. */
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
  /** Meters the summary call, once, whether or not it finished. */
  meter(usage: UpstreamUsage, model: string): Promise<void>;
  /** Appends the event under the turn's lease, with the cost the turn has not yet written. */
  write(event: CompactionEvent): Promise<void>;
}

/**
 * Compacts the session when the turn's last model call came past
 * `compactAt` of the model's context window (design, "Sessions compact").
 * The turn still holds the session, so nothing else writes a summary at the
 * same time. A missing window, a failed summary or nothing to summarize
 * leaves the transcript as it was and the turn's result unchanged; each is
 * logged by a code, never by a model id or the upstream's prose.
 */
export async function compactIfDue(run: SessionCompaction): Promise<void> {
  const share = run.context.config.compactAt;
  if (share === undefined) return;
  const window = await run.context.upstream.contextLength(run.model);
  if ("skipped" in window) {
    console.warn(JSON.stringify({ event: "rally_compaction_skipped", reason: window.skipped, ...(window.status ? { status: window.status } : {}) }));
    return;
  }
  if (run.lastCall.input_tokens + run.lastCall.output_tokens <= share * window.tokens) return;

  // A fresh read: messages others stored while the turn ran are not in the
  // turn's own state, and the queued turns say which messages are still owed.
  const loaded = await run.store.load(run.context.caller.accountId, run.sessionId);
  if (!loaded) return;
  const owed = new Set(loaded.queued.map((turn) => turn.messageId).filter((id): id is string => id !== null));
  const { head, tail } = sessionSplit(loaded.items, owed);
  if (!head.some((item) => item.type !== "compaction")) {
    console.warn(JSON.stringify({ event: "rally_compaction_skipped", reason: "nothing_to_summarize" }));
    return;
  }
  const names = new Map(loaded.participants.map((participant) => [participant.id, participant.name]));
  let summary: string;
  try {
    const written = await writeSummary({
      upstream: run.context.upstream,
      model: run.model,
      agentInstructions: run.instructions,
      transcript: transcriptText(head.map(({ sequence: _sequence, ...item }) => item), names),
      meter: (usage, model) => run.meter(usage, model),
    });
    summary = written.summary;
  } catch (error) {
    if (!(error instanceof UpstreamError)) logUnexpectedError(error);
    console.warn(JSON.stringify({ event: "rally_compaction_failed", code: error instanceof UpstreamError ? error.upstreamCode : "internal_error" }));
    return;
  }
  await run.write({
    type: "session.compaction",
    turn_id: run.turnId,
    item: { type: "compaction", id: mintId("cmp"), encrypted_content: encodeCompaction(summary) },
    // Everything not summarized stays: the tail, and anything stored after this read.
    from_sequence: tail[0]?.sequence ?? loaded.session.lastSequence + 1,
  });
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
