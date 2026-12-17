import { describe, expect, it } from "vitest";
import type { FunctionCall, ResponseStreamEvent } from "../../src/index";
import { Rally } from "../../src/index";

const addressing = { decision: "agent", source: "model", model: "test/addressing" };
const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_weather" };

/** A stateless stream in the order Rally sends a function call. */
const FRAMES = [
  { type: "response.created", sequence_number: 0, response: { id: "resp_1", status: "in_progress", output: [], addressing } },
  { type: "response.in_progress", sequence_number: 1, response: { id: "resp_1", status: "in_progress", output: [], addressing } },
  { type: "response.output_item.added", sequence_number: 2, output_index: 0, item: { ...call, arguments: "", status: "in_progress" } },
  { type: "response.function_call_arguments.delta", sequence_number: 3, item_id: "fc_1", output_index: 0, delta: '{"city":' },
  { type: "response.function_call_arguments.delta", sequence_number: 4, item_id: "fc_1", output_index: 0, delta: '"Paris"}' },
  { type: "response.function_call_arguments.done", sequence_number: 5, item_id: "fc_1", output_index: 0, arguments: '{"city":"Paris"}' },
  { type: "response.output_item.done", sequence_number: 6, output_index: 0, item: { ...call, arguments: '{"city":"Paris"}', status: "completed" } },
  {
    type: "response.completed",
    sequence_number: 7,
    response: { id: "resp_1", status: "completed", output: [{ ...call, arguments: '{"city":"Paris"}', status: "completed" }], addressing },
  },
];

function streamed(): Rally {
  const text = FRAMES.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("");
  return new Rally({
    apiKey: "rk_unit_test",
    baseURL: "http://rally.test",
    fetch: async () => new Response(text, { headers: { "content-type": "text/event-stream" } }),
  });
}

describe("a streamed function call", () => {
  it("builds its arguments once from the added item and the deltas", async () => {
    const events: ResponseStreamEvent[] = [];
    for await (const event of await streamed().responses.create({ model: "test/model", stream: true })) events.push(event);

    // What an accumulator does: start from the added item, then append each delta.
    let built = "";
    for (const event of events) {
      if (event.type === "response.output_item.added" && event.item.type === "function_call") built = event.item.arguments;
      if (event.type === "response.function_call_arguments.delta") built += event.delta;
    }
    expect(built).toBe('{"city":"Paris"}');
    expect(events.find((event) => event.type === "response.function_call_arguments.done")).toMatchObject({ arguments: '{"city":"Paris"}' });
    const last = events.at(-1);
    const final = last?.type === "response.completed" ? last.response : null;
    expect(final?.output.filter((item): item is FunctionCall => item.type === "function_call").map((item) => item.arguments)).toEqual([
      '{"city":"Paris"}',
    ]);
  });

  it("reads addressing from the created event's response and from the final response", async () => {
    const events: ResponseStreamEvent[] = [];
    for await (const event of await streamed().responses.create({ model: "test/model", stream: true })) events.push(event);

    const created = events[0];
    const last = events.at(-1);
    expect(created?.type === "response.created" ? created.response.addressing : null).toEqual(addressing);
    expect(last?.type === "response.completed" ? last.response.addressing : null).toEqual(addressing);
  });
});
