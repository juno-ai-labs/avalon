import Rally, { RallyError } from "@rally/sdk";
import type { StoredEvent } from "@rally/sdk";
import type { ChatMessage } from "./chat";
import { AGENT_NAME } from "./chat";

/**
 * The one Rally client, on the server only. It reads RALLY_BASE_URL and
 * RALLY_API_KEY. The key is fully trusted by Rally, so it never reaches the
 * browser: every call goes through this app's route handlers.
 */
let client: Rally | undefined;
export function rally(): Rally {
  client ??= new Rally();
  return client;
}

export const MODEL = process.env.RALLY_MODEL ?? "openai/gpt-4o-mini";

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : "")).join("");
}

/** The chat messages in a page of a session's log. */
export function chatMessages(events: readonly StoredEvent[], names: ReadonlyMap<string, string>): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const event of events) {
    if (event.type !== "session.item.done") continue;
    const item = event.item;
    if ((item.type ?? "message") !== "message" || !("role" in item)) continue;
    if (item.role !== "user" && item.role !== "assistant") continue;
    const text = textOf(item.content);
    if (text === "") continue;
    const authorId = item.role === "user" ? (item.author ?? null) : null;
    messages.push({
      id: item.id ?? event.id,
      authorId,
      speaker: authorId === null ? AGENT_NAME : (names.get(authorId) ?? "Someone"),
      text,
      toRoom: event.addressing?.decision === "people",
    });
  }
  return messages;
}

/** A route handler's answer for a failed Rally call: Rally's status and message. */
export function failure(error: unknown): Response {
  if (error instanceof RallyError) {
    return Response.json({ error: error.message, code: error.code }, { status: error.status ?? 502 });
  }
  throw error;
}
