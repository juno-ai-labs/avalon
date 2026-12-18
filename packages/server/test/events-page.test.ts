import { afterEach, expect, it } from "vitest";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A listing with no `limit` returns one page of 500 events, not the whole log,
// and says more follow (founder decision).

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

it("returns 500 events and has_more when the caller names no limit", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const items = Array.from({ length: 501 }, (_, index) => ({ role: "user", author: "p_maya", content: `note ${index}` }));
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }], items },
  });
  expect(created.status).toBe(200);

  const first = await rally.json<{ data: { sequence: number }[]; has_more: boolean; last_sequence: number }>(
    `/v1/sessions/${created.body.id}/events`,
  );
  expect(first.body.data).toHaveLength(500);
  expect(first.body.has_more).toBe(true);

  const rest = await rally.json<{ data: { sequence: number }[]; has_more: boolean }>(
    `/v1/sessions/${created.body.id}/events?after=${first.body.last_sequence}`,
  );
  expect(rest.body.data).toHaveLength(1);
  expect(rest.body.has_more).toBe(false);
});
