import { afterEach, expect, it, vi } from "vitest";
import { EventSink } from "../src/sessions/sink";
import { readEvents, startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// An upstream's own error message is its data: the caller gets the status, a
// code and Rally's words, and the message goes to the server's log only.

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(config: Parameters<typeof startRally>[0]["config"] = {}) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, config });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return { upstream, rally };
}

const UPSTREAM_WORDS = "Provider note for key sk-or-v1-abc: slow down";
const logged = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => String(call[0])).join("\n");

it("keeps an upstream 429 a 429 on a streamed request, in Rally's words, logging its code but not its prose", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { upstream, rally } = await setUp();
  upstream.queue({ refuse: { status: 429, code: "rate_limit_exceeded", message: UPSTREAM_WORDS } });

  const response = await rally.request("/v1/responses", { body: { model: "openai/gpt-4o-mini", input: "Hello", stream: true }, stream: true });
  const text = await response.text();

  expect(response.status).toBe(429);
  expect(JSON.parse(text)).toEqual({
    error: { type: "rate_limit_error", code: "rate_limited", param: null, message: "The upstream is rate limiting (rate_limit_exceeded). Retry after a pause." },
  });
  expect(JSON.parse(logged(warn))).toEqual({ event: "rally_upstream_error", status: 429, code: "rate_limit_exceeded" });
  expect(logged(warn)).not.toContain(UPSTREAM_WORDS);
});

it("answers an upstream refusal of a streamed request with an error response, not a stream", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { upstream, rally } = await setUp();
  upstream.queue({ refuse: { status: 400, code: "invalid_model", message: UPSTREAM_WORDS } });

  const response = await rally.request("/v1/responses", { body: { model: "no/such-model", input: "Hello", stream: true }, stream: true });

  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: { code: "upstream_error", message: "The upstream failed (invalid_model)." } });
});

it("fails a started stream with the upstream's code and none of its words", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { upstream, rally } = await setUp();
  upstream.queue({ text: "Half", fail: { code: "server_error", message: UPSTREAM_WORDS } });

  const events = await readEvents(await rally.request("/v1/responses", { body: { model: "openai/gpt-4o-mini", input: "Hello", stream: true }, stream: true }));

  expect(events.at(-1)?.event).toBe("response.failed");
  expect((events.at(-1)?.data.response as { error: unknown }).error).toEqual({ code: "upstream_error", message: "The upstream failed (server_error)." });
});

it("keeps the upstream's words out of a session's event log", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { upstream, rally } = await setUp();
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "openai/gpt-4o-mini" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  upstream.queue({ text: "Half", fail: { code: "server_error", message: UPSTREAM_WORDS } });

  await rally.json(`/v1/sessions/${created.body.id}/events`, {
    body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }] },
  });
  const log = await rally.json<{ data: { type: string; error?: unknown }[] }>(`/v1/sessions/${created.body.id}/events?after=0`);

  expect(log.status, JSON.stringify(log.body)).toBe(200);
  expect(log.body.data.find((event) => event.type === "session.turn.failed")?.error).toEqual({
    code: "upstream_error",
    message: "The upstream failed (server_error).",
  });
  expect(JSON.stringify(log.body)).not.toContain("sk-or-v1-abc");
});

it("logs an unexpected failure of a started stream by name, never by its message", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { rally } = await setUp({
    usage: {
      record: () => {
        throw new TypeError("connection to postgres://ledger:hunter2@db failed");
      },
    },
  });

  const events = await readEvents(await rally.request("/v1/responses", { body: { model: "openai/gpt-4o-mini", input: "Hello", stream: true }, stream: true }));

  expect((events.at(-1)?.data.response as { error: unknown }).error).toEqual({ code: "internal_error", message: "Rally failed while handling this request." });
  const line = JSON.parse(logged(error)) as Record<string, unknown>;
  expect(line).toMatchObject({ event: "rally_unhandled_error", name: "TypeError", code: null });
  expect(JSON.stringify(line)).not.toContain("hunter2");
});

it("logs an unexpected failure of a session request's event stream by name", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const sink = new EventSink(false);

  await sink.failed(new RangeError("row value secret-value out of range"));

  expect(await sink.json().json()).toEqual({ object: "list", data: [{ type: "error", error: { code: "internal_error", message: "Rally failed while running this request." } }] });
  expect(JSON.parse(logged(error))).toMatchObject({ event: "rally_unhandled_error", name: "RangeError" });
  expect(logged(error)).not.toContain("secret-value");
});
