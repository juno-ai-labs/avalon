import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A session at its budget starts no turn. A request for one is answered as a
// message is, with `rally:no_reply`, and a turn left queued names only a turn
// it really waits for.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(budget: number) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "openai/gpt-4o-mini" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }], budget: { limit: budget } },
  });
  expect(created.status).toBe(200);
  return { upstream, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

describe("a session at its budget", () => {
  it("answers a respond with budget_reached and queues no turn", async () => {
    const { rally, upstream, id } = await setUp(0.0005);
    const spent = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
    expect(spent.at(-1)!.type).toBe("session.budget_reached");
    const message = spent.find((event) => event.item?.role === "user")!.item!;

    const responded = await post(rally, id, [{ type: "session.input.respond" }]);
    expect(responded.map((event) => [event.type, event.item?.type, event.item?.reason, event.item?.message_id])).toEqual([
      ["session.item.done", "rally:no_reply", "budget_reached", message.id],
    ]);
    const read = await rally.json<{ status: string }>(`/v1/sessions/${id}`);
    expect(read.body.status).toBe("budget_reached");
    expect(upstream.responses).toHaveLength(1);
  });

  it("queues a late steer behind nothing when the turn it missed spent the budget", async () => {
    const { rally, upstream, id } = await setUp(0.3);
    const answering = latch();
    upstream.queue({ text: "Here is one.", cost: 0.3, hold: answering.promise });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    answering.open();

    const carried = await first;
    const queued = carried.find((event) => event.type === "session.turn.queued")!;
    expect(queued).toMatchObject({ on_behalf_of: "p_maya", behind: null });
    expect(carried.at(-1)!.type).toBe("session.budget_reached");
  });
});
