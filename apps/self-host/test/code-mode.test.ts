import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { EchoMcpServer } from "../../../packages/server/test/helpers/mcp";
import { API_KEY, CREDENTIAL_KEY } from "../../../packages/server/test/helpers/rally";
import { FakeUpstream } from "../../../packages/server/test/helpers/upstream";

const root = fileURLToPath(new URL("..", import.meta.url));
let mf: Miniflare;
let upstream: FakeUpstream;
let mcp: EchoMcpServer;

/**
 * The template's own Worker bundle, as `wrangler deploy` would upload it, run
 * on workerd with a real Worker Loader and the test Postgres.
 */
beforeAll(async () => {
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", "dist"], { cwd: root, stdio: "pipe" });
  upstream = await new FakeUpstream().start();
  mcp = await new EchoMcpServer().start();
  mf = new Miniflare({
    modules: true,
    scriptPath: `${root}dist/worker.js`,
    compatibilityDate: "2026-08-01",
    compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
    bindings: {
      RALLY_API_KEYS: API_KEY,
      OPENROUTER_API_KEY: "or-test",
      OPENROUTER_BASE_URL: upstream.url,
      DATABASE_URL: inject("databaseUrl"),
      RALLY_CREDENTIAL_KEY: CREDENTIAL_KEY,
      RALLY_ALLOW_PRIVATE_MCP: "true",
    },
    workerLoaders: { LOADER: {} },
  });
  await mf.ready;
});

afterAll(async () => {
  await mf?.dispose();
  await upstream?.stop();
  await mcp?.stop();
});

async function call(path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await mf.dispatchFetch(`http://rally.test${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

type Event = { type: string; item?: Record<string, unknown> };

it("emits a program's two function calls together and replays its MCP call from the receipt (acceptance 15)", async () => {
  const program = [
    "const sum = await tools.echo__add({ a: 1, b: 2 });",
    "const [a, b] = await Promise.all([tools.lookup_a({}), tools.lookup_b({})]);",
    "return { sum, a, b };",
  ].join("\n");
  upstream.queue({ calls: [{ name: "code_execute", arguments: { code: program } }] }, { text: "All three are in." });
  const fn = (name: string) => ({ type: "function", name, parameters: { type: "object", properties: {} } });
  const created = await call("/v1/sessions", {
    agent: {
      model: "deepseek/deepseek-v4.1-flash-1214",
      tools: [{ type: "rally:code" }, { type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "shared-token" }, fn("lookup_a"), fn("lookup_b")],
    },
    participants: [{ id: "p_maya", name: "Maya" }],
  });
  expect(created.status).toBe(200);
  const id = String(created.body.id);

  const first = await call(`/v1/sessions/${id}/events`, { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, gather it all.", reply: "always" }] });
  const events = first.body.data as Event[];
  const handed = events.filter((event) => event.item?.type === "function_call").map((event) => event.item!);
  expect(handed.map((item) => item.name).sort()).toEqual(["lookup_a", "lookup_b"]);
  expect(new Set(handed.map((item) => item.parent_id)).size).toBe(1);
  const waiting = events.at(-1) as Event & { call_ids: { call_id: string }[] };
  expect(waiting.type).toBe("session.requires_action");
  expect(waiting.call_ids.map((entry) => entry.call_id).sort()).toEqual(handed.map((item) => String(item.call_id)).sort());
  expect(mcp.calls).toHaveLength(1);

  const results = handed.map((item) => ({ type: "session.input.tool_result", call_id: item.call_id, output: JSON.stringify(item.name === "lookup_a" ? "alpha" : "beta") }));
  const second = await call(`/v1/sessions/${id}/events`, { events: results });
  const finished = second.body.data as Event[];
  const program_ = finished.find((event) => event.item?.type === "rally:code_call" && event.item.status === "completed")!.item!;
  expect(JSON.parse(String(program_.output))).toEqual({ sum: 3, a: "alpha", b: "beta" });
  expect(finished.map((event) => event.type)).toContain("session.turn.completed");
  expect(mcp.calls).toHaveLength(1);
});

it("runs the entry's contract in the isolate, and logs a refusal inside a program once across its reruns", async () => {
  // beforeToolCall is a config port the template does not set, so its once-per-call half is proved on Node only (packages/server/test/code-mode-calls.test.ts).
  const program = [
    "const names = Object.keys(tools).sort();",
    "const probed = typeof tools.then;",
    "let refused = null;",
    "try { await tools.theo_notes({}); } catch (error) { refused = [error.code, JSON.parse(error.message).error.code]; }",
    "const found = await tools.lookup({});",
    "return { names, probed, refused, found };",
  ].join("\n");
  upstream.queue({ calls: [{ name: "code_execute", arguments: { code: program } }] }, { text: "Found it." });
  const fn = (name: string) => ({ type: "function", name, parameters: { type: "object", properties: {} } });
  const created = await call("/v1/sessions", {
    agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: [{ type: "rally:code" }, fn("lookup")] },
    participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo", tools: [fn("theo_notes")] }],
  });
  expect(created.status).toBe(200);
  const id = String(created.body.id);

  const first = await call(`/v1/sessions/${id}/events`, { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, look it up.", reply: "always" }] });
  const events = first.body.data as Event[];
  const codeCall = events.find((event) => event.item?.type === "rally:code_call")!.item!;
  expect(events.filter((event) => event.item?.type === "rally:refused_call").map((event) => event.item)).toEqual([
    expect.objectContaining({ name: "theo_notes", code: "tool_belongs_to_another_participant", on_behalf_of: "p_maya", parent_id: codeCall.id }),
  ]);
  const handed = events.find((event) => event.item?.type === "function_call")!.item!;
  expect(handed).toMatchObject({ name: "lookup", parent_id: codeCall.id });

  const second = await call(`/v1/sessions/${id}/events`, { events: [{ type: "session.input.tool_result", call_id: handed.call_id, output: JSON.stringify("alpha") }] });
  const finished = second.body.data as Event[];
  const returned = finished.find((event) => event.item?.type === "rally:code_call" && event.item.status === "completed")!.item!;
  expect(JSON.parse(String(returned.output))).toEqual({
    names: ["lookup", "theo_notes"],
    probed: "undefined",
    refused: ["tool_error", "tool_belongs_to_another_participant"],
    found: "alpha",
  });

  const log = (await call(`/v1/sessions/${id}/events?after=0`)).body.data as Event[];
  expect(log.filter((event) => event.item?.type === "rally:refused_call")).toHaveLength(1);
});
