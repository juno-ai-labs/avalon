import { afterEach, describe, expect, it } from "vitest";
import { createRallyServer, staticKeys } from "../src/server";
import { API_KEY, CREDENTIAL_KEY, testStore } from "./helpers/rally";
import { pauseStore, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// A turn that ends after its caller left hands the session to nobody: a
// queued turn handed to that request would run for no one and stop at once,
// and the person who asked would lose their answer. The queue is held for the
// next request instead. The server runs in-process so the test owns the
// request's abort signal.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

/** The server in-process over a store whose renewals wait, once they have read, until the test opens them. */
async function setUp(agent: Record<string, unknown>) {
  const upstream = await new FakeUpstream().start();
  running.push({ stop: () => upstream.stop() });
  // The turn's last renewal waits, once it has read, until the test lets it go on to its release.
  const paused = pauseStore(testStore(), "renewTurn", { after: true });
  const rally = createRallyServer({
    authenticate: staticKeys(() => API_KEY),
    upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
    store: () => paused.store,
    credentialKey: () => CREDENTIAL_KEY,
    usage: { record: () => undefined },
    turnLeaseRenewMs: 600_000,
  });
  const call = (path: string, body: unknown, signal?: AbortSignal) =>
    rally.fetch(
      new Request(`http://rally.test${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }),
      {},
    );
  const events = async (response: Promise<Response>) => ((await (await response).json()) as { data: Event[] }).data;
  const created = (await (await call("/v1/sessions", {
    agent,
    participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }],
  })).json()) as { id: string };
  const path = `/v1/sessions/${created.id}/events`;
  return { upstream, paused, path, events, post: (body: unknown, signal?: AbortSignal) => call(path, body, signal) };
}

const message = (author: string, content: string, reply = "always") => ({ events: [{ type: "session.input.message", author, content, reply }] });

describe("a turn that ends after its caller left", () => {
  it("leaves the next queued turn for the next request rather than starting it for nobody", async () => {
    const { upstream, paused, events, post } = await setUp({ model: "deepseek/deepseek-v4.1-flash-1214" });
    upstream.queue({ text: "Here is yours, Maya." }, { text: "Here is yours, Theo." });
    const mayasCaller = new AbortController();
    const mayas = post(message("p_maya", "Atlas, mine first."), mayasCaller.signal);
    await until(() => paused.arrived() === 1, "Maya's turn finished its last step");
    const theos = await events(post(message("p_theo", "Atlas, then mine.")));
    expect(theos.map((event) => event.type)).toContain("session.turn.queued");
    mayasCaller.abort();
    paused.open();
    await mayas;

    const next = await events(post(message("p_maya", "Thanks.", "never")));
    expect(next.find((event) => event.type === "session.turn.created")).toMatchObject({ on_behalf_of: "p_theo" });
    expect(next.map((event) => event.type)).toContain("session.turn.completed");
    expect(upstream.responses).toHaveLength(2);
  });

  it("leaves the next queued turn for the next request when its release would have waited but a cancel settles it", async () => {
    const runSql = { type: "function", name: "run_sql", parameters: { type: "object", properties: {} } };
    const { upstream, paused, events, post } = await setUp({ model: "deepseek/deepseek-v4.1-flash-1214", tools: [runSql] });
    upstream.queue({ calls: [{ name: "run_sql" }] }, { text: "Here is yours, Theo." });
    const mayasCaller = new AbortController();
    const mayas = post(message("p_maya", "Atlas, run it."), mayasCaller.signal);
    await until(() => paused.arrived() === 1, "Maya's turn handed out its call and renewed");
    // Recorded after the turn's last read: its release settles it cancelled instead of waiting.
    expect(await events(post({ events: [{ type: "session.input.cancel" }] }))).toEqual([]);
    const theos = await events(post(message("p_theo", "Atlas, then mine.")));
    expect(theos.map((event) => event.type)).toContain("session.turn.queued");
    mayasCaller.abort();
    paused.open();
    await mayas;

    const next = await events(post(message("p_maya", "Thanks.", "never")));
    expect(next.find((event) => event.type === "session.turn.created")).toMatchObject({ on_behalf_of: "p_theo" });
    expect(next.map((event) => event.type)).toContain("session.turn.completed");
    expect(upstream.responses).toHaveLength(2);
  });
});
