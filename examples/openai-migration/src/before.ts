/**
 * BEFORE: a one-person terminal chat on the OpenAI SDK.
 *
 *   OPENAI_API_KEY=... node src/before.ts
 *
 * The shape most Responses API apps have: the app keeps the conversation and
 * sends all of it on every request.
 */
import { createInterface } from "node:readline/promises";
import OpenAI from "openai";
import type { ResponseInputItem } from "openai/resources/responses/responses";

const client = new OpenAI(); // reads OPENAI_API_KEY and OPENAI_BASE_URL
const model = process.env.MODEL ?? "gpt-4o-mini";
const history: ResponseInputItem[] = [];

for await (const text of createInterface({ input: process.stdin })) {
  history.push({ role: "user", content: text });
  const response = await client.responses.create({ model, instructions: "Keep answers short.", input: history });
  history.push(...(response.output as ResponseInputItem[]));
  console.log(`Assistant: ${response.output_text}`);
}
