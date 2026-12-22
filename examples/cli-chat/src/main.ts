/**
 * A terminal chat for several people and one agent, on one Rally session.
 *
 *   RALLY_BASE_URL=... RALLY_API_KEY=... node src/main.ts --name Maya
 *   RALLY_BASE_URL=... RALLY_API_KEY=... node src/main.ts --name Theo --session <id>
 *
 * The first command starts a session and prints the second. Each terminal is
 * one person: what you type is posted as your message, and every terminal
 * shows everyone's messages and the agent's replies. Rally decides whether
 * each message is for the agent; one it judges was for the people is marked
 * "(to the room)" and gets no reply.
 *
 * The agent has one function tool, `next_meeting`. Rally hands each call back
 * to the terminal whose request is running the turn, and that terminal runs
 * it as the person the call acts for.
 */
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import Rally from "@juno-ai-labs/rally";
import type { ClientEvent } from "@juno-ai-labs/rally";
import { nextMeetingFor } from "./calendar.ts";
import { chatLines } from "./transcript.ts";
import type { ChatLine } from "./transcript.ts";

const AGENT_NAME = "Atlas";
const POLL_MS = 1000;

const { values } = parseArgs({
  options: {
    name: { type: "string" },
    session: { type: "string" },
    model: { type: "string", default: process.env.RALLY_MODEL ?? "deepseek/deepseek-v4.1-flash-1214" },
  },
});
if (!values.name) {
  console.error("Usage: node src/main.ts --name <your name> [--session <session id>]");
  process.exit(2);
}

// Reads RALLY_BASE_URL and RALLY_API_KEY. The key stays in this process: in a
// real product it lives on your backend, never in a person's client.
const rally = new Rally();
const me = { id: `p_${values.name.toLowerCase().replace(/[^a-z0-9]+/gu, "_")}`, name: values.name };

let sessionId = values.session;
if (sessionId === undefined) {
  const session = await rally.sessions.create({
    agent: {
      model: values.model,
      instructions: "Keep answers short.",
      addressing: { agent_name: AGENT_NAME },
      tools: [
        {
          type: "function",
          name: "next_meeting",
          description: "The next meeting on the calendar of the person who asked.",
          parameters: { type: "object", properties: {} },
        },
      ],
    },
  });
  sessionId = session.id;
  console.log(`Started session ${sessionId}. Someone else joins with:\n  node src/main.ts --name <name> --session ${sessionId}\n`);
}
await rally.sessions.participants.put(sessionId, me.id, { name: me.name });
console.log(`You are ${me.name}. Talk to ${AGENT_NAME} by name, or to each other. Ctrl+D leaves.\n`);

const names = new Map<string, string>();
const printed = new Set<string>();
const show = (line: ChatLine) => {
  if (printed.has(line.id)) return;
  printed.add(line.id);
  if (line.speaker === me.name) return; // you saw it as you typed it
  console.log(`${line.speaker}: ${line.text}${line.toRoom ? "  (to the room)" : ""}`);
};

// Everyone's messages and the agent's replies arrive by reading the
// session's log from the last sequence seen.
let after = 0;
let stopped = false;
async function poll(): Promise<void> {
  while (!stopped) {
    const page = await rally.sessions.events.list(sessionId!, { after, limit: 100 });
    chatLines(page.data, names, AGENT_NAME).forEach(show);
    if (page.data.length > 0) after = page.last_sequence;
    if (!page.has_more) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
const polling = poll();

// Your own message runs its turn in this request, so the agent's answer
// streams here as it is written. A turn queued behind yours also runs here.
const input = createInterface({ input: process.stdin });
for await (const text of input) {
  if (text.trim() === "") continue;
  let events: ClientEvent[] = [{ type: "session.input.message", author: me.id, content: text }];
  while (events.length > 0) {
    const stream = await rally.sessions.events.stream(sessionId, { events });
    events = [];
    let streaming: string | null = null;
    for await (const event of stream) {
      if (event.type === "session.turn.output_text.delta") {
        if (streaming === null) process.stdout.write(`${AGENT_NAME}: `);
        // Marked at once, so the log reader does not print it a second time.
        printed.add(event.item_id);
        streaming = event.item_id;
        process.stdout.write(event.delta);
      }
      if (event.type === "session.item.done" && event.item.type === "message" && event.item.id === streaming) {
        process.stdout.write("\n");
        streaming = null;
      }
      if (event.type === "session.item.done" && event.addressing?.decision === "people") {
        console.log("  (to the room)");
      }
      // A function call runs as the person in `on_behalf_of`: the author of
      // the message the agent is answering. That is not always you: a turn
      // queued behind yours runs in this request too. The turn waits for the
      // result, which the next request sends.
      if (event.type === "session.item.done" && event.item.type === "function_call") {
        const output = nextMeetingFor(event.item.on_behalf_of ?? null);
        events.push({ type: "session.input.tool_result", call_id: event.item.call_id, output });
      }
    }
  }
}

stopped = true;
await polling;
await rally.sessions.participants.delete(sessionId, me.id);
