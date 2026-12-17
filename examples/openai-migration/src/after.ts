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
import type { ResponseCreateParamsNonStreaming, ResponseInputItem } from "openai/resources/responses/responses";

const client = new OpenAI();
// CHANGED: Rally reaches models through OpenRouter, so names carry the provider.
const model = process.env.MODEL ?? "openai/gpt-4o-mini";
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

/** Rally's fields on top of OpenAI's. The SDK sends unknown fields as they are. */
type RallyParams = ResponseCreateParamsNonStreaming & {
  participants: { id: string; name: string }[];
  addressing: { agent_name: string };
};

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
  const params: RallyParams = {
    model,
    instructions: "Keep answers short.",
    input: history,
    participants: [...people.values()],
    addressing: { agent_name: AGENT_NAME },
  };
  const response = await client.responses.create(params);
  // Unchanged, and it matters: when the message was for the people, the
  // output is one `rally:no_reply` item. Keeping it in the history tells the
  // agent later that the message was said to the room, not left unanswered.
  history.push(...(response.output as ResponseInputItem[]));

  // CHANGED: the agent may stay quiet.
  if (response.output_text !== "") console.log(`${AGENT_NAME}: ${response.output_text}`);
}
