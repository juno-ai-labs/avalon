import { afterEach, describe, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A steer the turn never gave the model is queued as its own turn at release
// (design step 5), unless the turn was cancelled: a cancel, or its author
// leaving, stops what they asked for, the steer included.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp() {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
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

/** Maya's turn is answering; she steers it, then `stop` ends it before it reads the steer. */
async function steerThenStop(stop: (rally: RunningRally, id: string) => Promise<void>) {
  const { rally, upstream, id } = await setUp();
  const answering = latch();
  upstream.queue({ text: "Here is one.", hold: answering.promise });
  const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
  await until(() => upstream.responses.length === 1, "Maya's turn called the model");
  const steered = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" }]);
  expect(steered.map((event) => event.type)).toEqual(["session.item.done"]);
  await stop(rally, id);
  answering.open();
  const carried = await first;
  const read = await rally.json<{ status: string }>(`/v1/sessions/${id}`);
  return { carried, upstream, status: read.body.status };
}

describe("a steer the turn never read, when the turn is cancelled", () => {
  it("starts no turn for it after a cancel", async () => {
    const { carried, upstream, status } = await steerThenStop(async (rally, id) => {
      expect(await post(rally, id, [{ type: "session.input.cancel" }])).toEqual([]);
    });
    expect(carried.filter((event) => event.type.startsWith("session.turn.") || event.type === "session.message.requeued").map((event) => event.type)).toEqual([
      "session.turn.created",
      "session.turn.cancelled",
    ]);
    expect(upstream.responses).toHaveLength(1);
    expect(status).toBe("idle");
  });

  it("starts no turn for it after its author leaves", async () => {
    const { carried, upstream, status } = await steerThenStop(async (rally, id) => {
      expect((await rally.request(`/v1/sessions/${id}/participants/p_maya`, { method: "DELETE" })).status).toBe(200);
    });
    expect(carried.filter((event) => event.type.startsWith("session.turn.") || event.type === "session.message.requeued").map((event) => event.type)).toEqual([
      "session.turn.created",
      "session.turn.cancelled",
    ]);
    expect(upstream.responses).toHaveLength(1);
    expect(status).toBe("idle");
  });
});

describe("a steer sent after a cancel", () => {
  /** Maya's turn is answering when `send` posts; the turn then ends and the first request carries what follows. */
  async function whileAnswering(send: (rally: RunningRally, id: string) => Promise<Event[]>) {
    const { rally, upstream, id } = await setUp();
    const answering = latch();
    upstream.queue({ text: "Here is one.", hold: answering.promise }, { text: "Here are two." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, give me one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const sent = await send(rally, id);
    answering.open();
    const carried = await first;
    return { sent, carried, upstream };
  }

  const steer = { type: "session.input.message", author: "p_maya", content: "Make it two.", delivery: "steer" };

  function expectItsOwnAnswer(sent: Event[], carried: Event[], upstream: FakeUpstream) {
    // Queued as its own turn, not joined to the cancelled one.
    expect(sent.map((event) => event.type)).toEqual(["session.item.done", "session.message.requeued", "session.turn.queued"]);
    const steerTurn = sent.find((event) => event.type === "session.turn.queued")!.turn_id;
    expect(carried.filter((event) => event.type.startsWith("session.turn.")).map((event) => [event.type, event.turn_id === steerTurn])).toEqual([
      ["session.turn.created", false],
      ["session.turn.cancelled", false],
      ["session.turn.created", true],
      ["session.turn.completed", true],
    ]);
    expect(upstream.responses).toHaveLength(2);
    expect(JSON.stringify(upstream.responses[1]!.input)).toContain("Make it two.");
  }

  it("gets a turn and an answer when it follows the cancel in another request", async () => {
    const { sent, carried, upstream } = await whileAnswering(async (rally, id) => {
      expect(await post(rally, id, [{ type: "session.input.cancel" }])).toEqual([]);
      return post(rally, id, [steer]);
    });
    expectItsOwnAnswer(sent, carried, upstream);
  });

  it("gets a turn and an answer when it follows the cancel in the same request", async () => {
    const { sent, carried, upstream } = await whileAnswering((rally, id) => post(rally, id, [{ type: "session.input.cancel" }, steer]));
    expectItsOwnAnswer(sent, carried, upstream);
  });
});
