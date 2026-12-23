import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UsageEvent } from "../src/config";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A summary the model did not finish is never returned as a compaction: the
// developer would replace their transcript with it. The call is still metered.

const running: { stop(): Promise<void> }[] = [];
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const thing of running.splice(0)) await thing.stop();
});

async function compact(step: Parameters<FakeUpstream["queue"]>[0]) {
  const upstream = await new FakeUpstream().start();
  const recorded: UsageEvent[] = [];
  const rally = await startRally({ upstream, config: { usage: { record: (event) => void recorded.push(event) } } });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  upstream.queue(step);
  const response = await rally.json<Record<string, unknown>>("/v1/responses/compact", {
    body: {
      model: "openai/gpt-6.1-terra",
      input: [
        { role: "user", content: "Write the Q3 report." },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Q3 revenue was 4.2M." }] },
      ],
    },
  });
  return { response, recorded };
}

it("refuses to compact with a summary whose call failed part way, and meters the call", async () => {
  const { response, recorded } = await compact({ text: "The team asked for", fail: { code: "server_error", message: "overloaded" }, cost: 0.002 });

  expect(response.status).toBe(502);
  expect(response.body).toMatchObject({ error: { code: "upstream_error", message: "The upstream failed (server_error)." } });
  expect(recorded.map(({ kind, cost }) => ({ kind, cost }))).toEqual([{ kind: "compaction", cost: 0.002 }]);
});

it("refuses to compact with a summary whose call the upstream failed before serving, and meters nothing", async () => {
  const { response, recorded } = await compact({ fail: { code: "server_error", message: "Provider returned error" }, failUnmetered: true });

  expect(response.status).toBe(502);
  expect(response.body).toMatchObject({ error: { code: "upstream_error", message: "The upstream failed (server_error)." } });
  expect(recorded).toEqual([]);
});

it("refuses to compact with a summary whose stream was cut off", async () => {
  const { response } = await compact({ text: "The team asked for", cutOff: true });

  expect(response.status).toBe(502);
  expect(response.body).toMatchObject({ error: { code: "upstream_error", message: "The upstream failed (stream_ended)." } });
});

it("refuses to compact with a summary the model finished blank, and meters the call", async () => {
  const { response, recorded } = await compact({ text: "  \n ", cost: 0.002 });

  expect(response.status).toBe(502);
  expect(response.body).toMatchObject({ error: { code: "upstream_error", message: "The upstream failed (summary_empty)." } });
  expect(recorded.map(({ kind, cost }) => ({ kind, cost }))).toEqual([{ kind: "compaction", cost: 0.002 }]);
});
