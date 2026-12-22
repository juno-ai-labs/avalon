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
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }], budget: { limit: budget } },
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

  it("is marked budget_reached when its limit is lowered below what a free session spent", async () => {
    const { rally, upstream, id } = await setUp(1);
    upstream.queue({ text: "Done.", cost: 0.2 });
    expect((await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }])).at(-1)!.type).toBe("session.idle");

    const lowered = await rally.json<{ status: string; events: Event[] }>(`/v1/sessions/${id}`, { body: { budget: { limit: 0.1 } } });
    expect(lowered.status).toBe(200);
    expect(lowered.body.status).toBe("budget_reached");
    expect(lowered.body.events.map((event) => event.type)).toEqual(["session.budget_reached"]);
  });

  it("is marked budget_reached, and starts no queued turn, when the author of a turn waiting at the budget leaves", async () => {
    const { rally, upstream, id } = await setUp(1);
    const runSql = { type: "function", name: "run_sql", parameters: { type: "object", properties: {} } };
    expect((await rally.json(`/v1/sessions/${id}/participants/p_maya`, { method: "PUT", body: { name: "Maya", tools: [runSql] } })).status).toBe(200);
    upstream.queue({ calls: [{ name: "run_sql" }], cost: 0.2 });
    expect((await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, run it.", reply: "always" }])).at(-1)!.type).toBe("session.requires_action");
    expect(types(await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, mine.", reply: "always" }]))).toContain("session.turn.queued");
    // Lowered while the turn waits: the session stays held, so its status waits for the turn to end.
    expect((await rally.json(`/v1/sessions/${id}`, { body: { budget: { limit: 0.1 } } })).body).toMatchObject({ status: "requires_action" });

    const removed = await rally.json<{ events: Event[] }>(`/v1/sessions/${id}/participants/p_maya`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(types(removed.body.events).filter((type) => type !== "session.item.done")).toEqual(["session.participant.left", "session.turn.cancelled", "session.budget_reached"]);
    const read = await rally.json<{ status: string }>(`/v1/sessions/${id}`);
    expect(read.body.status).toBe("budget_reached");
    expect(upstream.responses).toHaveLength(1);
  });
});

const types = (events: Event[]) => events.map((event) => event.type);
