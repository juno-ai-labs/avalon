import { afterEach, describe, expect, it, vi } from "vitest";
import { createRallyServer, staticKeys } from "../src/server";
import type { SessionStore } from "../src/store/types";
import type { RunningRally } from "./helpers/rally";
import { API_KEY, CREDENTIAL_KEY, startRally, testStore } from "./helpers/rally";
import { latch, pauseStore, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const thing of running.splice(0)) await thing.stop();
});

const fn = (name: string, description: string) => ({ type: "function", name, description, parameters: { type: "object", properties: {} } });
const maya = { id: "p_maya", name: "Maya", tools: [fn("run_sql", "Runs SQL on Maya's warehouse.")] };
const theo = { id: "p_theo", name: "Theo" };

async function setUp(options: { store?: SessionStore; renewMs?: number } = {}) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({
    upstream,
    ...(options.store ? { store: options.store } : {}),
    ...(options.renewMs ? { config: { turnLeaseRenewMs: options.renewMs } } : {}),
  });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return { upstream, rally };
}

async function createSession(rally: RunningRally, body: Record<string, unknown> = {}): Promise<string> {
  const created = await rally.json<{ id: string }>("/v1/sessions", { body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [maya, theo], ...body } });
  expect(created.status).toBe(200);
  return created.body.id;
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const types = (events: Event[]) => events.map((event) => event.type);
const ask = (author: string, content: string) => ({ type: "session.input.message", author, content, reply: "always" });

describe("a turn that ends without its caller", () => {
  it("adds a call's cost to the session's usage when its turn lost the lease during the call", async () => {
    let now = 1_800_000_000_000;
    // The timer never renews: the lease lapses when the test moves the store's clock.
    const { rally, upstream } = await setUp({ store: testStore({ clock: () => now }), renewMs: 3_600_000 });
    const id = await createSession(rally);
    const answering = latch();
    upstream.queue({ text: "Too late.", cost: 0.25, hold: answering.promise });
    const first = post(rally, id, [ask("p_maya", "Atlas, go.")]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    now += 86_400_000;
    const repaired = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Still there?", reply: "never" }]);
    expect(types(repaired)).toContain("session.turn.interrupted");
    answering.open();
    await first;

    const read = await rally.json<{ usage: { cost: number; by_participant: Record<string, number> } }>(`/v1/sessions/${id}`);
    expect(read.body.usage).toEqual({ cost: 0.25, by_participant: { p_maya: 0.25 } });
  });

  it("runs no turn granted to a request whose caller had already left", async () => {
    const upstream = await new FakeUpstream().start();
    running.push({ stop: () => upstream.stop() });
    const rally = createRallyServer({
      authenticate: staticKeys(() => API_KEY),
      upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
      store: () => testStore(),
      credentialKey: () => CREDENTIAL_KEY,
      usage: { record: () => undefined },
    });
    const call = (path: string, body: unknown, signal?: AbortSignal) =>
      rally.fetch(new Request(`http://rally.test${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }), {});
    const created = (await (await call("/v1/sessions", { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [maya] })).json()) as { id: string };
    const left = new AbortController();
    left.abort();

    const response = await call(`/v1/sessions/${created.id}/events`, { events: [ask("p_maya", "Atlas, go.")] }, left.signal);
    const events = ((await response.json()) as { data: Event[] }).data;
    expect(types(events)).toContain("session.turn.created");
    expect(types(events).filter((type) => type.startsWith("session.turn.") && type !== "session.turn.created")).toEqual([]);
    expect(upstream.responses).toHaveLength(0);
  });
});

describe("a turn settled at its release", () => {
  it("settles a turn cancelled after its last read as cancelled, not waiting, when it ends on a function call", async () => {
    // The turn has read the log for the last time and is about to wait on Maya's call.
    const pause = pauseStore(testStore(), "releaseTurn");
    const { rally, upstream } = await setUp({ store: pause.store });
    const id = await createSession(rally);
    upstream.queue({ calls: [{ name: "run_sql" }] });
    const first = post(rally, id, [ask("p_maya", "Atlas, pull Q3.")]);
    await until(() => pause.arrived() === 1, "Maya's turn reached its release");
    expect(await post(rally, id, [{ type: "session.input.cancel" }])).toEqual([]);
    pause.open();

    const carried = await first;
    expect(carried.find((event) => event.item?.type === "function_call")).toBeDefined();
    expect(types(carried).slice(-2)).toEqual(["session.turn.cancelled", "session.idle"]);
    const read = await rally.json<{ status: string }>(`/v1/sessions/${id}`);
    expect(read.body.status).toBe("idle");
  });

  it("fails a turn whose tools conflict and frees the session", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally, { agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: [fn("lookup", "Looks it up in the team wiki.")] } });
    const answering = latch();
    upstream.queue({ text: "One.", hold: answering.promise });
    const first = post(rally, id, [ask("p_maya", "Atlas, one.")]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    // Theo's turn is queued with the agent as it is now; then the agent's
    // `lookup` goes, and Theo defines a `lookup` of his own.
    const queued = await post(rally, id, [ask("p_theo", "Atlas, two.")]);
    const theosTurn = queued.find((event) => event.type === "session.turn.queued")!.turn_id;
    expect((await rally.json(`/v1/sessions/${id}`, { body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: [] } } })).status).toBe(200);
    expect((await rally.json(`/v1/sessions/${id}/participants/p_theo`, { method: "PUT", body: { name: "Theo", tools: [fn("lookup", "Looks it up in Theo's notes.")] } })).status).toBe(200);
    answering.open();

    const carried = await first;
    expect(carried.find((event) => event.type === "session.turn.failed")).toMatchObject({ turn_id: theosTurn, error: { code: "tool_definition_conflict" } });
    expect(carried.at(-1)!.type).toBe("session.idle");
    expect(upstream.responses).toHaveLength(1);
  });

  it("reports an error Rally did not expect as internal_error and logs where it came from", async () => {
    const inner = testStore();
    // The turn's own writes fail with an error no code path expects.
    const store: SessionStore = Object.create(inner, {
      append: { value: (...args: Parameters<SessionStore["append"]>) => (args[2].lease ? Promise.reject(new TypeError("Cannot read properties of undefined")) : inner.append(...args)) },
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { rally, upstream } = await setUp({ store });
    const id = await createSession(rally);
    // A refused call is stored by the turn's own append; an answer is stored by its release.
    upstream.queue({ calls: [{ name: "no_such_tool" }] });

    const events = await post(rally, id, [ask("p_maya", "Atlas, hi.")]);
    expect(events.find((event) => event.type === "session.turn.failed")!.error).toEqual({ code: "internal_error", message: "The turn failed." });
    expect(events.at(-1)!.type).toBe("session.idle");
    const lines = logged.mock.calls.map((args) => JSON.parse(String(args[0])) as Record<string, unknown>);
    expect(lines).toContainEqual(expect.objectContaining({ event: "rally_unhandled_error", name: "TypeError" }));
  });
});
