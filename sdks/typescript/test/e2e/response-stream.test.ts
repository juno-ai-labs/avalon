import { describe, expect, it } from "vitest";
import { collect, testClient } from "./client";

const rally = testClient();

describe("a streamed stateless response among people", () => {
  it("carries addressing on its responses and a function call's arguments once", async () => {
    const stream = await rally.responses.create({
      model: "test/model",
      participants: [
        { id: "p_ann", name: "Ann" },
        { id: "p_bob", name: "Bob" },
      ],
      tools: [{ type: "function", name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } } }],
      input: [{ role: "user", author: "p_ann", content: 'call get_weather {"city":"Paris"}' }],
      stream: true,
    });
    const events = await collect(stream);

    const created = events[0];
    const last = events.at(-1);
    expect(created?.type === "response.created" ? created.response.addressing : null).toMatchObject({ decision: "agent", source: "model" });
    expect(last?.type === "response.completed" ? last.response.addressing : null).toMatchObject({ decision: "agent", source: "model" });
    expect(events.map((event) => event.type as string)).not.toContain("rally:addressing.decided");

    let built = "";
    for (const event of events) {
      if (event.type === "response.output_item.added" && event.item.type === "function_call") built = event.item.arguments;
      if (event.type === "response.function_call_arguments.delta") built += event.delta;
    }
    expect(built).toBe('{"city":"Paris"}');
    const done = events.find((event) => event.type === "response.output_item.done");
    expect(done?.type === "response.output_item.done" ? done.item : null).toMatchObject({ type: "function_call", arguments: '{"city":"Paris"}' });
  });
});
