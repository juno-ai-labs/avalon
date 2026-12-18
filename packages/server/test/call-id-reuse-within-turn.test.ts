import { afterEach, describe, expect, it } from "vitest";
import { inProcessLoader } from "./helpers/code-loader";
import { EchoMcpServer } from "./helpers/mcp";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// An upstream that numbers call ids per response gives one turn the same id
// twice. Receipts, pending calls and a program's calls are keyed by ids Rally
// mints, so each call is its own; the upstream still reads its own call ids.

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(agentTools: Record<string, unknown>[], mayasTools: (mcpUrl: string) => Record<string, unknown>[]) {
  const upstream = await new FakeUpstream().start();
  upstream.callIdsPerResponse = true;
  const mcp = await new EchoMcpServer().start();
  const rally = await startRally({ upstream, config: { codeLoader: () => inProcessLoader() } });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() }, { stop: () => mcp.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: agentTools }, participants: [{ id: "p_maya", name: "Maya", tools: mayasTools(mcp.url) }] },
  });
  expect(created.status).toBe(200);
  return { upstream, mcp, rally, id: created.body.id };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const echo = (url: string) => [{ type: "mcp", server_label: "echo", server_url: url, authorization: "maya-token" }];
const ask = { type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" };
const ended = (events: Event[]) => events.filter((event) => ["session.turn.completed", "session.turn.failed", "session.turn.cancelled"].includes(event.type)).map((event) => event.type);

describe("an upstream that reuses a call id within one turn", () => {
  it("makes a second MCP call with the same id as its first", async () => {
    const { rally, upstream, mcp, id } = await setUp([], echo);
    upstream.queue({ calls: [{ name: "echo__whoami" }] }, { calls: [{ name: "echo__whoami" }] }, { text: "Done." });
    const events = await post(rally, id, [ask]);
    expect(ended(events)).toEqual(["session.turn.completed"]);
    expect(events.filter((event) => event.item?.type === "mcp_call").map((event) => [event.item!.call_id, event.item!.output])).toEqual([
      ["call_0", "Bearer maya-token"],
      ["call_0", "Bearer maya-token"],
    ]);
    expect(mcp.calls).toHaveLength(2);
  });

  it("hands out a second function call with the same id as its answered first, and resumes with each result", async () => {
    const runSql = { type: "function", name: "run_sql", parameters: { type: "object", properties: {} } };
    const { rally, upstream, id } = await setUp([], () => [runSql]);
    upstream.queue({ calls: [{ name: "run_sql" }] }, { calls: [{ name: "run_sql" }] }, { text: "Both are in." });
    expect((await post(rally, id, [ask])).at(-1)).toMatchObject({ type: "session.requires_action", call_ids: [{ call_id: "call_0" }] });
    const again = await post(rally, id, [{ type: "session.input.tool_result", call_id: "call_0", output: "[q3]" }]);
    expect(again.at(-1)).toMatchObject({ type: "session.requires_action", call_ids: [{ call_id: "call_0" }] });

    const done = await post(rally, id, [{ type: "session.input.tool_result", call_id: "call_0", output: "[q4]" }]);
    expect(ended(done)).toEqual(["session.turn.completed"]);
    const outputs = (upstream.responses[2]!.input as Record<string, unknown>[]).filter((item) => item.type === "function_call_output");
    expect(outputs.map((item) => [item.call_id, item.output])).toEqual([["call_0", "[q3]"], ["call_0", "[q4]"]]);
  });

  it("runs a second program with the same id as its first, making its own calls", async () => {
    const { rally, upstream, mcp, id } = await setUp([{ type: "rally:code" }], echo);
    const program = { calls: [{ name: "code_execute", arguments: { code: "return await tools.echo__whoami({});" } }] };
    upstream.queue(program, program, { text: "Done." });
    const events = await post(rally, id, [ask]);
    expect(ended(events)).toEqual(["session.turn.completed"]);
    expect(events.filter((event) => event.item?.type === "rally:code_call").map((event) => [event.item!.call_id, event.item!.output])).toEqual([
      ["call_0", "\"Bearer maya-token\""],
      ["call_0", "\"Bearer maya-token\""],
    ]);
    expect(mcp.calls).toHaveLength(2);

    // Each program's call names that program's `rally:code_call` by id, not the reused upstream id.
    const items = events.filter((event) => event.type === "session.item.done").map((event) => event.item!);
    const programs = items.filter((item) => item.type === "rally:code_call").map((item) => String(item.id));
    const children = items.filter((item) => item.type === "mcp_call");
    expect(new Set(programs).size).toBe(2);
    expect(children.map((item) => item.parent_id)).toEqual(programs);
    expect(children.map((item) => String(item.call_id).startsWith(`${String(item.parent_id)}_`))).toEqual([true, true]);
  });
});
