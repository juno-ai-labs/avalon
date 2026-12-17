import { describe, expect, it } from "vitest";
import type { FunctionCall, InputItem, ParticipantParam } from "../../src/index";
import { collect, testClient } from "./client";

const rally = testClient();
const MODEL = "test/model";

const room: ParticipantParam[] = [
  { id: "p_ann", name: "Ann" },
  { id: "p_bob", name: "Bob" },
];

describe("stateless responses", () => {
  it("1. answers with text read through output_text", async () => {
    const response = await rally.responses.create({ model: MODEL, input: "hello there" });

    expect(response.status).toBe("completed");
    expect(response.output_text).toBe("Echo: hello there");
    expect(response.output).toMatchObject([{ type: "message", role: "assistant" }]);
    expect(response.usage).toMatchObject({ total_tokens: 15, cost: 0.001, cost_details: { upstream_inference_cost: 0.001, addressing_cost: 0 } });
  });

  it("2. streams text deltas that join to the final text", async () => {
    const stream = await rally.responses.create({ model: MODEL, input: "hello stream", stream: true });
    const events = await collect(stream);

    const deltas = events.flatMap((event) => (event.type === "response.output_text.delta" ? [event.delta] : []));
    const last = events.at(-1);
    expect(deltas.length).toBe(2);
    expect(deltas.join("")).toBe("Echo: hello stream");
    expect(events[0]?.type).toBe("response.created");
    expect(last?.type).toBe("response.completed");
    expect(last?.type === "response.completed" ? last.response.output_text : null).toBe("Echo: hello stream");
  });

  it("3. hands back a function call and continues from its function_call_output", async () => {
    const tools = [{ type: "function" as const, name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } } }];
    const input: InputItem[] = [{ role: "user", content: 'call get_weather {"city":"Paris"}' }];
    const first = await rally.responses.create({ model: MODEL, input, tools });

    const call = first.output.find((item): item is FunctionCall => item.type === "function_call");
    expect(call).toMatchObject({ name: "get_weather", arguments: '{"city":"Paris"}' });

    const second = await rally.responses.create({
      model: MODEL,
      tools,
      input: [...input, ...first.output, { type: "function_call_output", call_id: call!.call_id, output: "sunny, 21C" }],
    });
    expect(second.output_text).toBe("Result: sunny, 21C");
  });

  it("4. answers a message among people with rally:no_reply", async () => {
    const response = await rally.responses.create({
      model: MODEL,
      participants: room,
      input: [{ role: "user", author: "p_ann", content: "Bob, lunch after this? (people)" }],
    });

    expect(response.output).toMatchObject([{ type: "rally:no_reply", reason: "people" }]);
    expect(response.addressing).toMatchObject({ decision: "people", source: "model" });
    expect(response.output_text).toBe("");
  });

  it("5. refuses a personal tool asked for by someone else, naming its owner", async () => {
    const response = await rally.responses.create({
      model: MODEL,
      participants: [
        { id: "p_ann", name: "Ann", tools: [{ type: "function", name: "read_inbox", parameters: { type: "object", properties: {} } }] },
        { id: "p_bob", name: "Bob" },
      ],
      input: [{ role: "user", author: "p_bob", content: "call read_inbox" }],
    });

    const refused = response.output.find((item) => item.type === "rally:refused_call");
    expect(refused).toMatchObject({
      type: "rally:refused_call",
      name: "read_inbox",
      on_behalf_of: "p_bob",
      code: "tool_belongs_to_another_participant",
    });
    expect(refused?.type === "rally:refused_call" ? refused.message : "").toContain("personal tool of Ann");
    expect(response.usage?.participant).toBe("p_bob");
  });

  it("6. compacts a transcript into one compaction item and keeps the newest message", async () => {
    const compacted = await rally.responses.compact({
      model: MODEL,
      participants: room,
      input: [
        { role: "user", author: "p_ann", content: "We should ship on Friday." },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Friday works.", annotations: [] }] },
        { role: "user", author: "p_bob", content: "What about the release notes?" },
      ],
    });

    expect(compacted.object).toBe("response.compaction");
    expect(compacted.output.filter((item) => item.type === "compaction")).toHaveLength(1);
    expect(compacted.output[0]?.type).toBe("compaction");
    expect(compacted.output.slice(1)).toEqual([{ type: "message", role: "user", author: "p_bob", content: "What about the release notes?" }]);
  });
});
