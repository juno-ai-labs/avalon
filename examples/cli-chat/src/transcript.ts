import type { StoredEvent } from "@juno-ai-labs/rally";

/** One line of the chat as a person reads it. */
export interface ChatLine {
  /** The item id, so a line printed while streaming is not printed again. */
  id: string;
  speaker: string;
  text: string;
  /** A message the agent judged was for the people, not for it. */
  toRoom: boolean;
}

/** The text of a message's content, whichever shape it arrived in. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : "")).join("");
}

/**
 * The chat lines in a page of stored events. `names` maps participant ids to
 * names, and learns new ones from `session.participant.joined`.
 */
export function chatLines(events: readonly StoredEvent[], names: Map<string, string>, agentName: string): ChatLine[] {
  const lines: ChatLine[] = [];
  for (const event of events) {
    if (event.type === "session.participant.joined" || event.type === "session.participant.updated") {
      names.set(event.participant.id, event.participant.name);
      continue;
    }
    if (event.type !== "session.item.done") continue;
    const item = event.item;
    if ((item.type ?? "message") !== "message" || !("role" in item)) continue;
    if (item.role !== "user" && item.role !== "assistant") continue;
    const text = textOf(item.content);
    if (text === "") continue;
    const speaker = item.role === "assistant" ? agentName : (names.get(item.author ?? "") ?? "Someone");
    lines.push({ id: item.id ?? event.id, speaker, text, toRoom: event.addressing?.decision === "people" });
  }
  return lines;
}
