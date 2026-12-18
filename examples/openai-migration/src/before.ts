/**
 * BEFORE: a one-person terminal chat on the OpenAI SDK.
 *
 *   OPENAI_API_KEY=... node src/before.ts
 *
 * The shape most Responses API apps have: the app keeps the conversation and
 * sends all of it on every request, and runs the model's function calls
 * itself, as the one person signed in.
 */
import { createInterface } from "node:readline/promises";
import OpenAI from "openai";
import type { FunctionTool, Response, ResponseFunctionToolCall, ResponseInputItem } from "openai/resources/responses/responses";

const client = new OpenAI(); // reads OPENAI_API_KEY and OPENAI_BASE_URL
const model = process.env.MODEL ?? "gpt-4o-mini";
const history: ResponseInputItem[] = [];

const tools: FunctionTool[] = [
  {
    type: "function",
    name: "next_meeting",
    description: "The next meeting on the user's calendar.",
    parameters: { type: "object", properties: {} },
    strict: false,
  },
];
/** The app's own data: the signed-in user's calendar. There is only one user. */
const myNextMeeting = "Design review at 14:00";

const callsIn = (response: Response) =>
  response.output.filter((item): item is ResponseFunctionToolCall => item.type === "function_call");

for await (const text of createInterface({ input: process.stdin })) {
  history.push({ role: "user", content: text });
  let response = await client.responses.create({ model, instructions: "Keep answers short.", input: history, tools });
  history.push(...(response.output as ResponseInputItem[]));
  // Run each call as the signed-in user, then ask again with the results.
  while (callsIn(response).length > 0) {
    for (const call of callsIn(response)) {
      history.push({ type: "function_call_output", call_id: call.call_id, output: myNextMeeting });
    }
    response = await client.responses.create({ model, instructions: "Keep answers short.", input: history, tools });
    history.push(...(response.output as ResponseInputItem[]));
  }
  console.log(`Assistant: ${response.output_text}`);
}
