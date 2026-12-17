import OpenAI from "openai";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { API_KEY, startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// The OpenAI SDK's stream helper (`client.responses.stream()`) is how most
// clients read a streamed response. It throws on an event type it does not
// know and accumulates a call's arguments from `output_item.added` and the
// argument deltas, so the stream must be exactly OpenAI's.

let upstream: FakeUpstream;
let rally: RunningRally;
let client: OpenAI;

beforeEach(async () => {
  upstream = await new FakeUpstream().start();
  rally = await startRally({ upstream });
  client = new OpenAI({ apiKey: API_KEY, baseURL: `${rally.url}/v1` });
});

afterEach(async () => {
  await rally.close();
  await upstream.stop();
});

const participants = [
  { id: "p_maya", name: "Maya" },
  { id: "p_theo", name: "Theo" },
];
const tools = [{ type: "function" as const, name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } }, strict: false }];

/** A stateless request in auto mode, with Rally's fields beside the SDK's. */
function roomRequest(content: string) {
  return {
    model: "deepseek/deepseek-v4.1-flash-1214",
    input: [{ role: "user" as const, content, author: "p_maya" }],
    tools,
    participants,
    addressing: { mode: "auto" },
  } as unknown as OpenAI.Responses.ResponseCreateParamsStreaming;
}

it("streams a room's answer through the OpenAI SDK's stream helper, with addressing on the final response", async () => {
  upstream.queue({ text: "Sunny." });
  const stream = client.responses.stream(roomRequest("Atlas, is it sunny?"));
  const types: string[] = [];
  for await (const event of stream) types.push(event.type);
  const final = await stream.finalResponse();

  expect(types[0]).toBe("response.created");
  expect(types.at(-1)).toBe("response.completed");
  expect(final.output_text).toBe("Sunny.");
  expect((final as unknown as { addressing: unknown }).addressing).toEqual({ decision: "agent", source: "model", model: "typesafe/jev-1.14" });
});

it("streams a people-only message's no-reply through the stream helper, with addressing on the response", async () => {
  upstream.decide = () => ({ message_0: "people" });
  const stream = client.responses.stream(roomRequest("Theo, did you see the numbers?"));
  let created: unknown;
  for await (const event of stream) if (event.type === "response.created") created = event.response;
  const final = await stream.finalResponse();

  expect((created as { addressing: unknown }).addressing).toEqual({ decision: "people", source: "model", model: "typesafe/jev-1.14" });
  expect((final as unknown as { addressing: unknown }).addressing).toEqual({ decision: "people", source: "model", model: "typesafe/jev-1.14" });
  expect(final.output.map((item) => item.type)).toEqual(["rally:no_reply"]);
  expect(upstream.responses).toHaveLength(0);
});

it("sends a function call's arguments once: output_item.added plus the deltas add up to them", async () => {
  upstream.queue({ calls: [{ name: "get_weather", arguments: { city: "Oslo" } }] });
  const stream = client.responses.stream(roomRequest("Atlas, weather in Oslo?"));
  let accumulated = "";
  for await (const event of stream) {
    if (event.type === "response.output_item.added" && event.item.type === "function_call") accumulated += event.item.arguments;
    if (event.type === "response.function_call_arguments.delta") accumulated += event.delta;
  }
  const final = await stream.finalResponse();

  expect(accumulated).toBe('{"city":"Oslo"}');
  expect(final.output).toEqual([expect.objectContaining({ type: "function_call", arguments: '{"city":"Oslo"}', status: "completed" })]);
});
