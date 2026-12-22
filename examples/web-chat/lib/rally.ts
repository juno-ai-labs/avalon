import Rally, { RallyError } from "@juno-ai-labs/rally";
import type { ClientEvent, FunctionTool, SessionEvent, StoredEvent } from "@juno-ai-labs/rally";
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

export const MODEL = process.env.RALLY_MODEL ?? "deepseek/deepseek-v4.1-flash-1214";

/** The agent's one function tool. Rally hands each call back to this app to run. */
export const TOOLS: FunctionTool[] = [
  {
    type: "function",
    name: "next_meeting",
    description: "The next meeting on the calendar of the person who asked.",
    parameters: { type: "object", properties: {} },
  },
];

/**
 * The app's own data: each person's calendar. This example knows people only
 * by the name they joined with; a real app would look the person up by id in
 * its own users and read the calendar with that person's credentials.
 */
const nextMeetings = new Map([
  ["maya", "Design review at 14:00"],
  ["theo", "1:1 with Sam at 16:00"],
]);

/**
 * Runs the function calls in a post's events and sends their results, until
 * the turn asks for nothing more.
 *
 * Each call runs as the person in its `on_behalf_of`: the author of the
 * message the agent is answering. That is not always the person whose post
 * this is: a turn queued behind theirs runs in their request too. It is null
 * only when no person started the turn, and then the call acts for no one.
 */
export async function runToolCalls(roomId: string, events: readonly SessionEvent[]): Promise<void> {
  let posted = events;
  for (;;) {
    const calls = posted.flatMap((event) =>
      event.type === "session.item.done" && event.item.type === "function_call" ? [event.item] : [],
    );
    if (calls.length === 0) return;
    const session = await rally().sessions.retrieve(roomId);
    const names = new Map(session.participants.map((participant) => [participant.id, participant.name.toLowerCase()]));
    const results: ClientEvent[] = calls.map((call) => {
      const actor = call.on_behalf_of ?? null;
      const person = actor === null ? undefined : names.get(actor);
      const output = person === undefined ? "No person to act for." : (nextMeetings.get(person) ?? "Nothing on the calendar.");
      return { type: "session.input.tool_result", call_id: call.call_id, output };
    });
    posted = (await rally().sessions.events.create(roomId, { events: results })).data;
  }
}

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
