import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A turn that waits on a function result runs in two requests. What it
// reports and stores is what it spent in both, and the budget check before
// its second run counts everything the session has spent, including a
// decision paid for in the request that resumed it.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

const runSql = { type: "function", name: "run_sql", parameters: { type: "object", properties: {} } };

async function setUp(budget: number | null) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: { model: "deepseek/deepseek-v4.1-flash-1214" },
      participants: [{ id: "p_maya", name: "Maya", tools: [runSql] }, { id: "p_theo", name: "Theo" }],
      ...(budget === null ? {} : { budget: { limit: budget } }),
    },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

describe("a turn resumed after its function result", () => {
  it("reports what it spent before and after it waited", async () => {
    const { rally, upstream, id } = await setUp(null);
    upstream.queue({ calls: [{ name: "run_sql" }], cost: 0.25 }, { text: "Q3 is in.", cost: 0.1 });
    const asked = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull Q3.", reply: "always" }]);
    const call = asked.find((event) => event.item?.type === "function_call")!.item!;

    const resumed = await post(rally, id, [{ type: "session.input.tool_result", call_id: call.call_id, output: "[rows]" }]);
    expect(resumed.find((event) => event.type === "session.turn.completed")!.usage).toEqual({
      cost: 0.35,
      input_tokens: 20,
      output_tokens: 10,
      participant: "p_maya",
    });
    const read = await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${id}`);
    expect(read.body.usage.cost).toBe(0.35);
  });

  it("calls no model when a decision in the request that resumed it reached the budget", async () => {
    const { rally, upstream, id } = await setUp(0.3);
    upstream.queue({ calls: [{ name: "run_sql" }], cost: 0.25 });
    upstream.decisionUsage = { input_tokens: 50, output_tokens: 2, cost: 0.16 };
    const asked = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull Q3.", reply: "always" }]);
    const call = asked.find((event) => event.item?.type === "function_call")!.item!;

    // Theo's message goes to the decision model, whose cost takes the session to 0.41 of 0.30.
    const resumed = await post(rally, id, [
      { type: "session.input.tool_result", call_id: call.call_id, output: "[rows]" },
      { type: "session.input.message", author: "p_theo", content: "Did that work?" },
    ]);
    expect(upstream.decisions).toHaveLength(1);
    expect(resumed.find((event) => event.type === "session.turn.failed")).toMatchObject({ error: { code: "budget_reached" } });
    expect(upstream.responses).toHaveLength(1);
  });
});
