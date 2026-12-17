import { afterEach, describe, expect, it } from "vitest";
import { inProcessLoader } from "./helpers/code-loader";
import { EchoMcpServer } from "./helpers/mcp";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; turn_id?: string | null; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

/**
 * Two fake upstreams, each numbering its call ids from `call_1_0`: a turn on
 * the second reuses the call id a turn on the first was given, as an upstream
 * that numbers calls per response does.
 */
async function setUp(codeMode: boolean) {
  const first = await new FakeUpstream().start();
  const second = await new FakeUpstream().start();
  let current = first;
  const rally = await startRally({
    upstream: first,
    config: {
      upstream: () => ({ baseUrl: current.url, apiKey: "or-test" }),
      ...(codeMode ? { codeLoader: () => inProcessLoader() } : {}),
    },
  });
  running.push({ stop: () => rally.close() }, { stop: () => first.stop() }, { stop: () => second.stop() });
  return { rally, first, second, useSecond: () => (current = second) };
}

async function post(rally: RunningRally, sessionId: string, events: Record<string, unknown>[]): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, { body: { events } });
  expect(response.status).toBe(200);
  return response.body.data;
}

const ask = (author: string) => ({ type: "session.input.message", author, content: "Atlas, who am I to the echo server?", reply: "always" });

describe("an upstream that reuses a call id in a later turn", () => {
  it("runs a program again for the participant it now acts for, not from another turn's settled calls", async () => {
    const { rally, first, second, useSecond } = await setUp(true);
    const mcp = await new EchoMcpServer().start();
    running.push({ stop: () => mcp.stop() });
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: {
        agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: [{ type: "rally:code" }] },
        participants: [
          { id: "p_maya", name: "Maya", tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "maya-token" }] },
          { id: "p_theo", name: "Theo" },
        ],
      },
    });
    const id = created.body.id;
    const program = { calls: [{ name: "code_execute", arguments: { code: "return await tools.echo__whoami({});" } }] };
    first.queue(program, { text: "You are Maya." });
    second.queue(program, { text: "Done." });

    const mayas = await post(rally, id, [ask("p_maya")]);
    const mayasProgram = mayas.find((event) => event.item?.type === "rally:code_call")!.item!;
    expect(mayas.find((event) => event.item?.type === "mcp_call")!.item).toMatchObject({ output: "Bearer maya-token", parent_id: mayasProgram.id });
    useSecond();
    const theos = await post(rally, id, [ask("p_theo")]);

    const code = theos.find((event) => event.item?.type === "rally:code_call")!.item!;
    expect(code.call_id).toBe("call_1_0");
    expect(String(code.output)).not.toContain("maya-token");
    expect(theos.filter((event) => event.item?.type === "mcp_call")).toEqual([]);
    expect(theos.find((event) => event.item?.type === "rally:refused_call")!.item).toMatchObject({
      name: "echo__whoami",
      code: "tool_belongs_to_another_participant",
      on_behalf_of: "p_theo",
    });
    expect(mcp.calls).toHaveLength(1);
  });

  it("hands out a function call whose id an earlier turn's call had, and resumes it with its own result", async () => {
    const { rally, first, second, useSecond } = await setUp(false);
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: {
        agent: { model: "deepseek/deepseek-v4.1-flash-1214" },
        participants: [{ id: "p_maya", name: "Maya", tools: [{ type: "function", name: "run_sql", parameters: { type: "object", properties: {} } }] }],
      },
    });
    const id = created.body.id;
    first.queue({ calls: [{ name: "run_sql" }] }, { text: "Q3 is in." });
    second.queue({ calls: [{ name: "run_sql" }] }, { text: "Q4 is in." });

    await post(rally, id, [ask("p_maya")]);
    expect((await post(rally, id, [{ type: "session.input.tool_result", call_id: "call_1_0", output: "[q3]" }])).map((event) => event.type)).toContain("session.turn.completed");
    useSecond();
    const asked = await post(rally, id, [ask("p_maya")]);
    expect(asked.at(-1)).toMatchObject({ type: "session.requires_action", call_ids: [{ call_id: "call_1_0", expires_at: expect.any(Number) }] });

    const resumed = await post(rally, id, [{ type: "session.input.tool_result", call_id: "call_1_0", output: "[q4]" }]);
    expect(resumed.map((event) => event.type)).toContain("session.turn.completed");
    expect(JSON.stringify(second.responses[1]!.input)).toContain("[q4]");
  });
});
