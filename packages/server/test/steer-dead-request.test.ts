import { afterEach, describe, expect, it } from "vitest";
import type { SessionStore } from "../src/store/types";
import type { RunningRally } from "./helpers/rally";
import { startRally, testStore } from "./helpers/rally";
import { latch, pauseStore, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A steer joins its author's running turn while that turn's lease is live,
// even when the request running it is already gone. The turn never reads it.
// When the next request finds the lease expired and interrupts the turn, it
// queues the steer as its own turn, as a release does.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

/** A server whose store's clock the test moves, with no renewal on a timer in the test's time. `wrap` may stage the store. */
async function setUp(wrap: (store: SessionStore) => SessionStore = (store) => store) {
  const clock = { skew: 0 };
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, store: wrap(testStore({ clock: () => Date.now() + clock.skew })), config: { turnLeaseRenewMs: 600_000 } });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  return { clock, upstream, rally, id: created.body.id };
}

const ask = { type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" };
const steerIt = { type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" };
const theoAsks = { type: "session.input.message", author: "p_theo", content: "Is Atlas stuck?", reply: "never" };

describe("a steer that joined a turn whose request is gone", () => {
  it("is queued as its own turn when the turn is interrupted, and answered", async () => {
    let skew = 0;
    const upstream = await new FakeUpstream().start();
    // No renewal in the test's time: the stalled request stands for one whose process died.
    const rally = await startRally({ upstream, store: testStore({ clock: () => Date.now() + skew }), config: { turnLeaseRenewMs: 600_000 } });
    running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
    });
    const id = created.body.id;

    const stalled = latch();
    upstream.queue({ text: "Here is one.", hold: stalled.promise }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const steered = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
    expect(steered.map((event) => event.type)).toEqual(["session.item.done"]);
    const steer = steered[0]!.item!;

    skew = 3_600_000;
    const next = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Is Atlas stuck?", reply: "never" }]);
    expect(next.find((event) => event.type === "session.message.requeued")).toMatchObject({ message_id: steer.id });
    expect(next.find((event) => event.type === "session.turn.created")).toMatchObject({ on_behalf_of: "p_maya", message_id: steer.id });
    expect(next.filter((event) => event.type.startsWith("session.turn.") && !["session.turn.created", "session.turn.output_text.delta"].includes(event.type)).map((event) => event.type)).toEqual([
      "session.turn.interrupted",
      "session.turn.completed",
    ]);
    const input = upstream.responses[1]!.input as Record<string, unknown>[];
    expect(input.some((item) => item.role === "user" && String(item.content).endsWith("Make it two."))).toBe(true);

    stalled.open();
    await first;
  });

  it("is not read by a turn that queued before it, which the same request starts", async () => {
    const { clock, upstream, rally, id } = await setUp();
    const stalled = latch();
    upstream.queue({ text: "Here is one.", hold: stalled.promise }, { text: "42." }, { text: "Here are two." });
    const first = post(rally, id, [ask]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, 6 times 7?", reply: "always" }]);
    await post(rally, id, [steerIt]);

    clock.skew = 3_600_000;
    await post(rally, id, [theoAsks]);
    const read = (call: number) => JSON.stringify(upstream.responses[call]!.input);
    expect(read(1)).toContain("6 times 7?");
    expect(read(1)).not.toContain("Make it two.");
    expect(read(2)).toContain("Make it two.");
    stalled.open();
    await first;
  });

  it("is queued when the turn stored an item after it but died before a renewal read it", async () => {
    // The turn's append of its first step (a refused call) waits until the
    // steer is stored, so that step's event follows the steer. Its first
    // renewal, after its answer, then waits for good: the request stands for
    // one whose process died. The steer's own turn renews as usual.
    let step!: ReturnType<typeof pauseStore<"append">>;
    let renewal!: ReturnType<typeof pauseStore<"renewTurn">>;
    let renewals = 0;
    const { clock, upstream, rally, id } = await setUp((store) => {
      step = pauseStore(store, "append", { when: (_account, _session, input) => input.lease !== undefined });
      renewal = pauseStore(step.store, "renewTurn", { when: () => ++renewals === 1 });
      return renewal.store;
    });
    upstream.queue({ calls: [{ name: "unknown_tool" }] }, { text: "Here is one." }, { text: "Here are two." });
    const first = post(rally, id, [ask]);
    await until(() => step.arrived() === 1, "Maya's turn is storing its first step");
    const steer = (await post(rally, id, [steerIt]))[0]!.item!;
    step.open();
    await until(() => renewal.arrived() === 1, "Maya's turn stored its step, answered, and went to renew");

    clock.skew = 3_600_000;
    const next = await post(rally, id, [theoAsks]);
    expect(next.find((event) => event.type === "session.message.requeued")).toMatchObject({ message_id: steer.id });
    expect(next.filter((event) => event.type === "session.turn.interrupted" || event.type === "session.turn.completed").map((event) => event.type)).toEqual([
      "session.turn.interrupted",
      "session.turn.completed",
    ]);
    expect(upstream.responses).toHaveLength(3);
    renewal.open();
    await first;
  });
});

describe("a steer that joined a turn whose request is gone, when the turn was stopped", () => {
  async function steerThenStop(stop: (rally: RunningRally, id: string) => Promise<void>) {
    const { clock, upstream, rally, id } = await setUp();
    const stalled = latch();
    upstream.queue({ text: "Here is one.", hold: stalled.promise });
    const first = post(rally, id, [ask]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    expect((await post(rally, id, [steerIt])).map((event) => event.type)).toEqual(["session.item.done"]);
    await stop(rally, id);

    clock.skew = 3_600_000;
    const next = await post(rally, id, [theoAsks]);
    stalled.open();
    await first;
    return { next, upstream };
  }

  it("is not queued at the interrupt after a cancel", async () => {
    const { next, upstream } = await steerThenStop(async (rally, id) => {
      expect(await post(rally, id, [{ type: "session.input.cancel" }])).toEqual([]);
    });
    expect(next.map((event) => event.type)).toContain("session.turn.interrupted");
    expect(next.map((event) => event.type)).not.toContain("session.message.requeued");
    expect(next.map((event) => event.type)).not.toContain("session.turn.created");
    expect(upstream.responses).toHaveLength(1);
  });

  it("is not queued at the interrupt after its author leaves", async () => {
    const { next, upstream } = await steerThenStop(async (rally, id) => {
      expect((await rally.request(`/v1/sessions/${id}/participants/p_maya`, { method: "DELETE" })).status).toBe(200);
    });
    expect(next.map((event) => event.type)).toContain("session.turn.interrupted");
    expect(next.map((event) => event.type)).not.toContain("session.message.requeued");
    expect(next.map((event) => event.type)).not.toContain("session.turn.created");
    expect(upstream.responses).toHaveLength(1);
  });
});
