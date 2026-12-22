/**
 * AFTER: the same chat for several people and one agent, still on the OpenAI
 * SDK, now pointed at Rally.
 *
 *   OPENAI_BASE_URL=$RALLY_BASE_URL/v1 OPENAI_API_KEY=$RALLY_API_KEY node src/after.ts Maya Theo
 *
 * The arguments are the people in the room. Type `Name: message` to speak as
 * one of them. The changes from before.ts are marked CHANGED; everything else
 * is the same program.
 */
import { createInterface } from "node:readline/promises";
import OpenAI from "openai";
import type {
  FunctionTool,
  Response,
  ResponseCreateParamsNonStreaming,
  ResponseFunctionToolCall,
  ResponseInputItem,
} from "openai/resources/responses/responses";

const client = new OpenAI();
// CHANGED: Rally reaches models through OpenRouter, so names carry the provider.
// This example also picks another model; `openai/gpt-4o-mini` works here too.
const model = process.env.MODEL ?? "deepseek/deepseek-v4.1-flash-1214";
const history: ResponseInputItem[] = [];

// CHANGED: the people in the conversation, and what they call the agent. A
// real app knows a room's members from its own data. With one person, every
// message is for the agent; with two or more, Rally decides.
const AGENT_NAME = "Atlas";
const idOf = (name: string) => `p_${name.trim().toLowerCase().replace(/[^a-z0-9]+/gu, "_")}`;
const people = new Map(process.argv.slice(2).map((name) => [name.toLowerCase(), { id: idOf(name), name }]));
if (people.size === 0) {
  console.error("Usage: node src/after.ts <name> <name> ...");
  process.exit(2);
}

const tools: FunctionTool[] = [
  {
    type: "function",
    name: "next_meeting",
    description: "The next meeting on the calendar of the person who asked.",
    parameters: { type: "object", properties: {} },
    strict: false,
  },
];
// CHANGED: the app's own data now has a calendar per person, keyed by the
// participant ids it sends Rally.
const nextMeetings = new Map([
  [idOf("Maya"), "Design review at 14:00"],
  [idOf("Theo"), "1:1 with Sam at 16:00"],
]);

/** Rally's fields on top of OpenAI's. The SDK sends unknown fields as they are. */
type RallyParams = ResponseCreateParamsNonStreaming & {
  participants: { id: string; name: string }[];
  addressing: { agent_name: string };
};
/** CHANGED: Rally names the person each call acts for. */
type RallyCall = ResponseFunctionToolCall & { on_behalf_of: string | null };

const callsIn = (response: Response) =>
  response.output.filter((item): item is RallyCall => item.type === "function_call");

/**
 * CHANGED: a call runs as the person in `on_behalf_of`, with that person's
 * data and permissions, never as whoever typed last. Rally sets it to the
 * author of the message the agent is answering. It is null only when no
 * person started the turn; then the call acts for no one.
 */
function nextMeetingFor(personId: string | null): string {
  if (personId === null) return "No person to act for.";
  return nextMeetings.get(personId) ?? "Nothing on the calendar.";
}

for await (const line of createInterface({ input: process.stdin })) {
  // CHANGED: who is speaking. A real app takes this from its own sign-in.
  const match = /^\s*([^:]+):\s*(.+)$/u.exec(line);
  const author = match === null ? undefined : people.get(match[1]!.trim().toLowerCase());
  if (match === null || author === undefined) {
    console.log(`Type Name: message, as one of ${[...people.values()].map((person) => person.name).join(", ")}.`);
    continue;
  }

  // CHANGED: each message names its author.
  history.push({ role: "user", content: match[2]!, author: author.id } as ResponseInputItem);
  const params = (): RallyParams => ({
    model,
    instructions: "Keep answers short.",
    input: history,
    tools,
    participants: [...people.values()],
    addressing: { agent_name: AGENT_NAME },
  });
  let response = await client.responses.create(params());
  // Unchanged, and it matters: when the message was for the people, the
  // output is one `rally:no_reply` item. Keeping it in the history tells the
  // agent later that the message was said to the room, not left unanswered.
  // A function call goes back unchanged too: Rally reads its `on_behalf_of`
  // to know whose turn the results continue.
  history.push(...(response.output as ResponseInputItem[]));
  while (callsIn(response).length > 0) {
    for (const call of callsIn(response)) {
      history.push({ type: "function_call_output", call_id: call.call_id, output: nextMeetingFor(call.on_behalf_of) });
    }
    response = await client.responses.create(params());
    history.push(...(response.output as ResponseInputItem[]));
  }

  // CHANGED: the agent may stay quiet.
  if (response.output_text !== "") console.log(`${AGENT_NAME}: ${response.output_text}`);
}
