import { afterEach, describe, expect, it } from "vitest";
import type { RallyServerConfig, UsageEvent } from "../src/config";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(config: Partial<RallyServerConfig> = {}) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, config });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

describe("a steer or a cancel during a turn's last step", () => {
  it("answers a steer that arrived while a one-step turn was answering, without showing the model its delivery", async () => {
    const { rally, upstream, id } = await setUp();
    const answering = latch();
    upstream.queue({ text: "Here is one.", hold: answering.promise }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const steered = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    expect(steered.map((event) => event.type)).toEqual(["session.item.done"]);
    answering.open();

    const carried = await first;
    expect(upstream.responses).toHaveLength(2);
    const steer = (upstream.responses[1]!.input as Record<string, unknown>[]).find((item) => String(item.content).endsWith("Make it two."));
    expect(steer).toEqual({
      type: "message",
      role: "user",
      id: expect.any(String),
      status: "completed",
      content: '<rally_author>{"participant_id":"p_maya","name":"Maya"}</rally_author>\n\nMake it two.',
    });
    const replies = carried.filter((event) => event.item?.role === "assistant").map((event) => (event.item!.content as { text: string }[])[0]!.text);
    expect(replies).toEqual(["Here is one.", "Here are two."]);
    expect(carried.filter((event) => event.type.startsWith("session.turn.") && event.type !== "session.turn.created").map((event) => event.type)).toEqual([
      "session.turn.completed",
    ]);
  });

  it("settles a one-step turn as cancelled when the cancel arrived while it was answering", async () => {
    const { rally, upstream, id } = await setUp();
    const answering = latch();
    upstream.queue({ text: "A long answer.", hold: answering.promise });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    expect(await post(rally, id, [{ type: "session.input.cancel" }])).toEqual([]);
    answering.open();

    const carried = await first;
    const ended = carried.filter((event) => ["session.turn.completed", "session.turn.cancelled", "session.turn.failed"].includes(event.type));
    expect(ended.map((event) => event.type)).toEqual(["session.turn.cancelled"]);
    expect(carried.at(-1)!.type).toBe("session.idle");
  });
});

describe("a cancel while the model is writing", () => {
  it("ends the turn with the text so far, answers the next message, and still meters the call once when the upstream finishes", async () => {
    const recorded: UsageEvent[] = [];
    const { rally, upstream, id } = await setUp({ turnLeaseRenewMs: 20, usage: { record: (event) => void recorded.push(event) } });
    const rest = latch();
    upstream.queue({ text: "Rivers start small, then widen.", holdText: rest.promise, cost: 0.25 }, { text: "42.", cost: 0.5 });
    const maya = await rally.request(`/v1/sessions/${id}/events`, {
      body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, on rivers.", reply: "always" }] },
      stream: true,
    });
    const reader = maya.body!.pipeThrough(new TextDecoderStream()).getReader();
    let streamed = "";
    const readUntil = async (type: string) => {
      while (!streamed.includes(`event: ${type}\n`)) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`The stream ended before ${type}.`);
        streamed += chunk.value;
      }
    };
    await readUntil("session.turn.output_text.delta");
    await post(rally, id, [{ type: "session.input.cancel" }]);

    // The upstream is still writing: the turn has ended all the same, with what Maya saw.
    await readUntil("session.idle");
    const log = (await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events`)).body.data;
    expect(log.filter((event) => event.item?.role === "assistant").map((event) => [event.item!.status, event.item!.content])).toEqual([
      ["incomplete", [{ type: "output_text", text: "Rivers start sma", annotations: [] }]],
    ]);
    expect(log.map((event) => event.type).slice(-2)).toEqual(["session.turn.cancelled", "session.idle"]);
    expect(recorded).toEqual([]);

    const next = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, 6 times 7?", reply: "always" }]);
    expect(next.map((event) => event.type)).toContain("session.turn.completed");

    // Maya's response ends once the cut call is metered, and sends none of the rest.
    rest.open();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) streamed += chunk.value;
    expect(streamed).not.toContain("then widen");
    expect(recorded.map((event) => event.cost).sort()).toEqual([0.25, 0.5]);
    const session = (await rally.json<{ usage: { cost: number } }>(`/v1/sessions/${id}`)).body;
    expect(session.usage.cost).toBe(0.75);
  });
});
