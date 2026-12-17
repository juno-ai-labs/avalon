import { afterEach, describe, expect, it } from "vitest";
import type { SessionStore } from "../src/store/types";
import { EchoMcpServer } from "./helpers/mcp";
import type { RunningRally } from "./helpers/rally";
import { readEvents, startRally, testStore } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { watchPostgres } from "./helpers/postgres-wire";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; sequence?: number };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(options: { store?: SessionStore } = {}) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, ...(options.store ? { store: options.store } : {}) });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return { upstream, rally };
}

const maya = {
  id: "p_maya",
  name: "Maya",
  tools: [{ type: "function", name: "run_sql", description: "Runs SQL on Maya's warehouse.", parameters: { type: "object", properties: { query: { type: "string" } } } }],
};
const theo = { id: "p_theo", name: "Theo" };

async function createSession(rally: RunningRally, body: Record<string, unknown> = {}): Promise<string> {
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214", instructions: "You help a team.", addressing: { agent_name: "Atlas" } }, participants: [maya, theo], ...body },
  });
  expect(created.status).toBe(200);
  return created.body.id;
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const types = (events: Event[]) => events.map((event) => event.type);

describe("sessions", () => {
  it("refuses a participant id that no URL could address, naming the field", async () => {
    const { rally } = await setUp();
    const created = await rally.json<{ error: { param: string } }>("/v1/sessions", {
      body: { agent: { model: "m" }, participants: [theo, { id: "..", name: "Dot" }] },
    });
    expect(created.status).toBe(400);
    expect(created.body.error.param).toBe("participants.1.id");
  });

  it("creates, reads and deletes a session without ever showing a token", async () => {
    const { rally } = await setUp();
    const id = await createSession(rally, {
      participants: [{ ...theo, tools: [{ type: "mcp", server_label: "docs", server_url: "https://mcp.example.com/mcp", authorization: "secret-token" }] }],
      budget: { limit: 5 },
    });
    const read = await rally.json<Record<string, unknown>>(`/v1/sessions/${id}`);
    expect(read.body).toMatchObject({ id, object: "session", status: "idle", budget: { limit: 5, used: 0 } });
    expect(JSON.stringify(read.body)).not.toContain("secret-token");
    const other = await rally.json(`/v1/sessions/${id}`, { key: "someone-else" });
    expect(other.status).toBe(401);
    expect((await rally.json(`/v1/sessions/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await rally.json(`/v1/sessions/${id}`)).status).toBe(404);
  });

  it("pages the event log, saying there is more only when more follows", async () => {
    const { rally } = await setUp();
    const id = await createSession(rally);
    for (const text of ["One (people)", "Two (people)"]) {
      await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: text, reply: "never" }]);
    }
    type Page = { data: Event[]; last_sequence: number; has_more: boolean };
    const all = (await rally.json<Page>(`/v1/sessions/${id}/events?after=0`)).body;
    const total = all.data.length;
    expect(all.has_more).toBe(false);

    const first = (await rally.json<Page>(`/v1/sessions/${id}/events?after=0&limit=${total - 1}`)).body;
    expect(first.data).toHaveLength(total - 1);
    expect(first.has_more).toBe(true);
    const rest = (await rally.json<Page>(`/v1/sessions/${id}/events?after=${first.last_sequence}&limit=1`)).body;
    expect(rest.data.map((event) => event.sequence)).toEqual([all.last_sequence]);
    expect(rest.has_more).toBe(false);
  });

  it("runs a function call to the developer and back, with a people-only message accepted while it waits (acceptance 6)", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally);
    upstream.queue({ calls: [{ name: "run_sql", arguments: { query: "select revenue" } }] }, { text: "Q3 revenue was 4.2M." });

    const first = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull Q3 revenue.", reply: "always" }]);
    expect(types(first)).toEqual(["session.item.done", "session.turn.created", "session.in_progress", "session.item.done", "session.requires_action"]);
    const call = first[3]!.item as { call_id: string; on_behalf_of: string; type: string };
    expect(call).toMatchObject({ type: "function_call", on_behalf_of: "p_maya" });
    expect(first[4]!.call_ids).toEqual([expect.objectContaining({ call_id: call.call_id })]);

    upstream.decide = () => ({ message_0: "people" });
    const chatter = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Maya, lunch after this?" }]);
    expect(chatter.map((event) => (event.item as { type?: string })?.type)).toEqual(["message", "rally:no_reply"]);

    const resumed = await post(rally, id, [{ type: "session.input.tool_result", call_id: call.call_id, output: "[4.2M]" }]);
    expect(types(resumed)).toEqual(["session.item.done", "session.in_progress", "session.item.done", "session.turn.completed", "session.idle"]);
    expect(resumed[3]).toMatchObject({ usage: expect.objectContaining({ participant: "p_maya" }) });

    const listed = await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events?after=0`);
    const sequences = listed.body.data.map((event) => event.sequence!);
    expect(new Set(sequences).size).toBe(sequences.length);
    const lunch = listed.body.data.findIndex((event) => (event.item as { content?: unknown })?.content === "Maya, lunch after this?");
    const output = listed.body.data.findIndex((event) => (event.item as { type?: string })?.type === "function_call_output");
    expect(lunch).toBeGreaterThan(-1);
    expect(lunch).toBeLessThan(output);
    const modelInput = JSON.stringify(upstream.responses[1]!.input);
    expect(modelInput).toContain("Maya, lunch after this?");
  });

  it("queues a second message for the agent and runs its turn on the first request (acceptance 7)", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally);
    const answering = latch();
    upstream.queue({ text: "First answer.", hold: answering.promise }, { text: "Second answer." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const second = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, two.", reply: "always" }]);
    answering.open();
    expect(types(second)).toEqual(["session.item.done", "session.turn.queued"]);
    const queuedTurn = second[1]!.turn_id;

    const carried = await first;
    const created = carried.filter((event) => event.type === "session.turn.created").map((event) => event.turn_id);
    expect(created).toHaveLength(2);
    expect(created[1]).toBe(queuedTurn);
    expect(second[1]!.behind).toBe(created[0]);
    const completed = carried.filter((event) => event.type === "session.turn.completed").map((event) => event.turn_id);
    expect(completed).toEqual(created);
    expect(types(carried).at(-1)).toBe("session.idle");
  });

  it("reports two queued turns as behind the turn that holds the session, and runs them in order", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally);
    const answering = latch();
    upstream.queue({ text: "First answer.", hold: answering.promise }, { text: "Second answer." }, { text: "Third answer." });
    const first = post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, one.", reply: "always" }]);
    await until(() => upstream.responses.length === 1, "Maya's turn called the model");
    const second = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, two.", reply: "always" }]);
    const third = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, three.", reply: "always" }]);
    answering.open();
    const carried = await first;

    const created = carried.filter((event) => event.type === "session.turn.created").map((event) => event.turn_id);
    const queued = [second, third].map((events) => events.find((event) => event.type === "session.turn.queued")!);
    expect(queued.map((event) => event.behind)).toEqual([created[0], created[0]]);
    expect(queued.map((event) => event.turn_id)).toEqual(created.slice(1));
    expect(carried.filter((event) => event.type === "session.turn.completed").map((event) => event.turn_id)).toEqual(created);
  });

  it("reports a turn whose request was closed as interrupted, and lists every event once (acceptance 8)", async () => {
    let offset = 0;
    const store = testStore({ clock: () => Date.now() + offset });
    const { rally, upstream } = await setUp({ store });
    const id = await createSession(rally);
    upstream.queue({ text: "This will not finish.", delayMs: 3_000 });
    const controller = new AbortController();
    const response = await fetch(`${rally.url}/v1/sessions/${id}/events`, {
      method: "POST",
      signal: controller.signal,
      headers: { authorization: "Bearer rk_test_key", "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, start.", reply: "always" }] }),
    });
    const reader = response.body!.getReader();
    await reader.read();
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 300));

    offset = 31_000;
    upstream.decide = () => ({ message_0: "people" });
    const next = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Maya, did it stop?" }]);
    expect(types(next)[0]).toBe("session.turn.interrupted");
    expect(types(next)).toContain("session.idle");

    const listed = await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events?after=0`);
    const sequences = listed.body.data.map((event) => event.sequence!);
    expect(sequences).toEqual([...sequences].sort((left, right) => left - right));
    expect(new Set(sequences).size).toBe(sequences.length);
    expect(sequences[0]).toBe(1);
    expect(sequences.at(-1)).toBe(sequences.length);
  });

  it("makes one store read and one store write, six statements, before the model is called (acceptance 9)", async () => {
    const calls: string[] = [];
    const inner = testStore();
    const store = new Proxy(inner, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          calls.push(String(property));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    // Every statement sent to Postgres, BEGIN and COMMIT included: what a
    // round trip costs is counted, not which store method sent it.
    const wire = watchPostgres();
    try {
      const { rally, upstream } = await setUp({ store });
      const id = await createSession(rally);
      const seen: string[][] = [];
      const counted: string[][] = [];
      const snapshot = () => {
        seen.push([...calls]);
        counted.push([...wire.statements]);
        return { text: "ok" };
      };
      upstream.queue(snapshot, snapshot);

      calls.length = 0;
      wire.reset();
      await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
      calls.length = 0;
      wire.reset();
      await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, again." }]);
      expect(upstream.decisions).toHaveLength(1);
      expect(seen).toEqual([["load", "append"], ["load", "append"]]);
      // The load is one statement; the append is BEGIN, the lock, the read under it, one write, COMMIT.
      const turn = ["WITH", "BEGIN", "SELECT", "SELECT", "WITH", "COMMIT"];
      expect(counted).toEqual([turn, turn]);
    } finally {
      wire.restore();
    }
  });

  it("refuses a function result posted 61 seconds after its call and accepts one at 59 (acceptance 17)", async () => {
    let offset = 0;
    const store = testStore({ clock: () => Date.now() + offset });
    const { rally, upstream } = await setUp({ store });
    const id = await createSession(rally);

    upstream.queue({ calls: [{ name: "run_sql" }] }, { text: "I could not confirm it." });
    const late = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, pull it.", reply: "always" }]);
    const lateCall = (late.find((event) => (event.item as { type?: string })?.type === "function_call")!.item as { call_id: string }).call_id;
    offset += 61_000;
    const refused = await post(rally, id, [{ type: "session.input.tool_result", call_id: lateCall, output: "[late]" }]);
    expect(refused[0]).toMatchObject({ type: "session.tool_result.rejected", call_id: lateCall, reason: "overtime" });
    const output = refused.find((event) => (event.item as { type?: string })?.type === "function_call_output")!.item as { output: string };
    expect(output.output).toContain("tool_result_not_received");
    expect(types(refused)).toContain("session.turn.completed");

    upstream.queue({ calls: [{ name: "run_sql" }] }, { text: "Done." });
    const onTime = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, again.", reply: "always" }]);
    const onTimeCall = (onTime.find((event) => (event.item as { type?: string })?.type === "function_call")!.item as { call_id: string }).call_id;
    offset += 59_000;
    const accepted = await post(rally, id, [{ type: "session.input.tool_result", call_id: onTimeCall, output: "[on time]" }]);
    expect(types(accepted)).not.toContain("session.tool_result.rejected");
    expect((accepted[0]!.item as { output: string }).output).toBe("[on time]");
    expect(types(accepted)).toContain("session.turn.completed");
  });

  it("uses each participant's own MCP token and refuses someone with none (acceptance 5)", async () => {
    const mcp = await new EchoMcpServer().start();
    running.push({ stop: () => mcp.stop() });
    const { rally, upstream } = await setUp();
    const entry = (token: string) => ({ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: token });
    const id = await createSession(rally, {
      participants: [
        { id: "p_maya", name: "Maya", tools: [entry("maya-token")] },
        { id: "p_theo", name: "Theo", tools: [entry("theo-token")] },
        { id: "p_ana", name: "Ana" },
      ],
    });
    const whoami = (body: Record<string, unknown>) => {
      expect((body.tools as { name: string }[]).map((tool) => tool.name)).toContain("echo__whoami");
      return { calls: [{ name: "echo__whoami" }] };
    };
    upstream.queue(whoami, { text: "done" }, whoami, { text: "done" }, whoami, { text: "done" });

    const asked = async (author: string) => {
      const events = await post(rally, id, [{ type: "session.input.message", author, content: "Atlas, who am I?", reply: "always" }]);
      return events.find((event) => ["mcp_call", "rally:refused_call"].includes(String((event.item as { type?: string })?.type)))!.item as Record<string, unknown>;
    };
    expect(await asked("p_maya")).toMatchObject({ type: "mcp_call", output: "Bearer maya-token", credential: "participant", on_behalf_of: "p_maya" });
    expect(await asked("p_theo")).toMatchObject({ type: "mcp_call", output: "Bearer theo-token", credential: "participant" });
    expect(await asked("p_ana")).toMatchObject({ type: "rally:refused_call", code: "tool_belongs_to_another_participant" });
    expect(mcp.calls.map((call) => call.authorization)).toEqual(["Bearer maya-token", "Bearer theo-token"]);
  });

  it("will not send a token copied into another person's row in the store", async () => {
    const mcp = await new EchoMcpServer().start();
    running.push({ stop: () => mcp.stop() });
    const inner = testStore();
    // A store whose row for Theo holds Maya's ciphertext, as a write by someone
    // with access to the database would leave it.
    const store: SessionStore = Object.create(inner, {
      getCredential: {
        value: async (accountId: string, sessionId: string, owner: string | null, label: string) => {
          if (owner !== "p_theo") return inner.getCredential(accountId, sessionId, owner, label);
          const mayas = await inner.getCredential(accountId, sessionId, "p_maya", label);
          return mayas && { ...mayas, participantId: "p_theo" };
        },
      },
    });
    const { rally, upstream } = await setUp({ store });
    const entry = (token: string) => ({ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: token });
    const id = await createSession(rally, {
      participants: [
        { id: "p_maya", name: "Maya", tools: [entry("maya-token")] },
        { id: "p_theo", name: "Theo", tools: [entry("theo-token")] },
      ],
    });
    upstream.queue({ calls: [{ name: "echo__whoami" }] }, { text: "done" });
    const events = await post(rally, id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, who am I?", reply: "always" }]);
    expect(mcp.calls).toEqual([]);
    expect(JSON.stringify(events)).not.toContain("maya-token");
    expect(JSON.stringify(events)).toContain("credential_unreadable");
  });

  it("names a rejected field without echoing a key the caller chose", async () => {
    const { rally } = await setUp();
    const response = await rally.json<{ error: { code: string; param: string; message: string } }>("/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, metadata: { "maya@example.com": 1 }, participants: "Maya" },
    });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({ code: "invalid_field", param: "participants" });
    const keyed = await rally.json<{ error: { code: string; param: string; message: string } }>("/v1/sessions", {
      body: {
        agent: { model: "deepseek/deepseek-v4.1-flash-1214" },
        participants: [{ id: "p_maya", name: "Maya", metadata: { ok: 1 }, tools: [{ type: "mcp", server_label: "echo", server_url: "https://example.com/mcp", headers: { "x-maya-at-example": 5 } }] }],
      },
    });
    expect(keyed.status).toBe(400);
    expect(JSON.stringify(keyed.body)).not.toContain("x-maya-at-example");
    expect(keyed.body.error.param).toBe("participants[0].tools[0].headers._key_");
  });

  it("streams events, text deltas included, to a caller that asks for server-sent events", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally);
    upstream.queue({ text: "Hello there." });
    const response = await rally.request(`/v1/sessions/${id}/events`, {
      stream: true,
      body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, hi.", reply: "always" }] },
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = await readEvents(response);
    const deltas = events.filter((event) => event.event === "session.turn.output_text.delta").map((event) => event.data.delta);
    expect(deltas.join("")).toBe("Hello there.");
    expect(events.at(-1)!.event).toBe("session.idle");
  });

  it("stops at the budget and refuses new turns until it is raised", async () => {
    const { rally, upstream } = await setUp();
    const id = await createSession(rally, { budget: { limit: 0.0015 } });
    upstream.queue({ calls: [{ name: "unknown_tool" }], cost: 0.002 });
    const spent = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }]);
    expect(spent.find((event) => event.type === "session.turn.failed")).toMatchObject({ error: { code: "budget_reached" } });
    expect(types(spent).at(-1)).toBe("session.budget_reached");
    const refused = await post(rally, id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, again.", reply: "always" }]);
    expect(refused.map((event) => (event.item as { reason?: string })?.reason)).toContain("budget_reached");
    const raised = await rally.json<{ status: string }>(`/v1/sessions/${id}`, { body: { budget: { limit: 1 } } });
    expect(raised.body.status).toBe("idle");
  });
});
