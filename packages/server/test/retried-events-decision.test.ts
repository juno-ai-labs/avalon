import { afterEach, describe, expect, it } from "vitest";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A request retried with the same client event ids stores nothing new. Its
// messages were judged by the first attempt, so the retry asks the decision
// model nothing and pays for nothing.

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

describe("a retried events request", () => {
  it("asks the decision model nothing about the messages its first attempt stored", async () => {
    const upstream = await new FakeUpstream().start();
    const rally = await startRally({ upstream });
    running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
    });
    const id = created.body.id;
    upstream.decide = (body) => Object.fromEntries(Object.keys(body.questions as object).map((key) => [key, "people"]));
    const events = [{ id: "evt_lunch", type: "session.input.message", author: "p_maya", content: "Theo, lunch at noon?" }];

    const first = await rally.json<{ data: { type: string }[] }>(`/v1/sessions/${id}/events`, { body: { events } });
    expect(first.body.data.map((event) => event.type)).toEqual(["session.item.done", "session.item.done"]);
    const retried = await rally.json<{ data: unknown[] }>(`/v1/sessions/${id}/events`, { body: { events } });
    expect(retried.status).toBe(200);
    expect(retried.body.data).toEqual([]);
    expect(upstream.decisions).toHaveLength(1);
    const read = await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${id}`);
    expect(read.body.usage.cost).toBe(0.0001);
  });
});
