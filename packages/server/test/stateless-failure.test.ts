import type { MockInstance } from "vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UsageEvent } from "../src/config";
import { createRallyServer, staticKeys } from "../src/server";
import { API_KEY, readEvents, startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// How a stateless request that fails is reported: a failed stream still says
// what the caller was charged and shown, and a failure after the caller left
// still reaches the operator's log when Rally did not expect it.

const running: { stop(): Promise<void> }[] = [];
let error: MockInstance<typeof console.error>;
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const thing of running.splice(0)) await thing.stop();
});

const logged = () => error.mock.calls.map((call) => String(call[0]));

it("reports what a failed stream was charged for and what it showed, on response.failed", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  upstream.queue({ text: "Half an answer", fail: { code: "server_error", message: "overloaded" }, cost: 0.003 });

  const events = await readEvents(await rally.request("/v1/responses", {
    body: {
      model: "deepseek/deepseek-v4.1-flash-1214",
      participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }],
      addressing: { mode: "always" },
      input: [{ role: "user", author: "p_maya", content: "Atlas, draft it." }],
      stream: true,
    },
    stream: true,
  }));

  const failed = events.at(-1);
  expect(failed?.event).toBe("response.failed");
  expect(failed?.data.response).toMatchObject({
    status: "failed",
    error: { code: "upstream_error" },
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Half an answer" }] }],
    usage: { cost: 0.003, cost_details: { upstream_inference_cost: 0.003, addressing_cost: 0 }, participant: "p_maya" },
  });
});

/** A stateless server called as the runtime calls it, whose usage port runs `record`. */
async function direct(record: (event: UsageEvent) => void) {
  const upstream = await new FakeUpstream().start();
  running.push({ stop: () => upstream.stop() });
  const rally = createRallyServer({
    authenticate: staticKeys(() => API_KEY),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    usage: { record },
  });
  let release = () => undefined as void;
  upstream.queue({ text: "An answer.", hold: new Promise<void>((resolve) => { release = resolve; }) });
  const controller = new AbortController();
  const kept: Promise<unknown>[] = [];
  const send = (stream: boolean) =>
    rally.fetch(new Request("http://rally.test/v1/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash-1214", input: "Hello", stream }),
      signal: controller.signal,
    }), {}, { waitUntil: (work: Promise<unknown>) => void kept.push(work) });
  /** Leaves once the model call is open, then lets it finish. */
  const leave = async () => {
    await vi.waitFor(() => expect(upstream.responses).toHaveLength(1));
    controller.abort();
    release();
  };
  return { send, leave, kept };
}

const failingLedger = () => {
  throw new TypeError("connection to postgres://ledger:hunter2@db failed");
};

it("logs an unexpected failure of a non-streamed request whose caller has left, by name only", async () => {
  const { send, leave } = await direct(failingLedger);

  const answered = send(false);
  await leave();

  expect((await answered).status).toBe(499);
  expect(logged().map((line) => JSON.parse(line) as unknown)).toMatchObject([{ event: "rally_unhandled_error", name: "TypeError" }]);
  expect(logged().join("\n")).not.toContain("hunter2");
});

it("logs an unexpected failure of a stream whose caller has left", async () => {
  const { send, leave, kept } = await direct(failingLedger);

  // The 200 comes with the model call's first event, so the call is open by then.
  const response = await send(true);
  await leave();
  await response.body?.cancel();
  // The stream's tail, handed to waitUntil, is the work that fails.
  await Promise.all(kept);

  expect(logged().map((line) => JSON.parse(line) as unknown)).toMatchObject([{ event: "rally_unhandled_error", name: "TypeError" }]);
  expect(logged().join("\n")).not.toContain("hunter2");
});

it("does not log a caller's leaving itself", async () => {
  const { send, leave } = await direct(() => undefined);

  const answered = send(false);
  await leave();

  expect((await answered).status).toBe(499);
  expect(logged()).toEqual([]);
});
