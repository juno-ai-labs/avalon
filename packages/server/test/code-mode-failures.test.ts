import { afterEach, expect, it } from "vitest";
import type { ToolCallCheck } from "../src/config";
import { inProcessLoader } from "./helpers/code-loader";
import { EchoMcpServer } from "./helpers/mcp";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

/*
 * Code Mode on Node: the real runner, turn and store, with the program run by
 * the in-process stand-in for the Worker Loader (test/helpers/code-loader.ts).
 */

it("replays a program's MCP call that failed before reaching a receipt from the log, without asking beforeToolCall or calling again", async () => {
  const upstream = await new FakeUpstream().start();
  const mcp = await new EchoMcpServer().start();
  const checked: Pick<ToolCallCheck, "name" | "arguments">[] = [];
  const rally = await startRally({
    upstream,
    config: {
      codeLoader: () => inProcessLoader(),
      // Arguments that are not JSON fail the MCP call before its receipt is written.
      beforeToolCall: (call) => {
        checked.push({ name: call.name, arguments: call.arguments });
        return call.kind === "mcp" ? { arguments: "not json" } : undefined;
      },
    },
  });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() }, { stop: () => mcp.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: {
        model: "deepseek/deepseek-v4.1-flash-1214",
        tools: [
          { type: "rally:code" },
          { type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "shared-token" },
          { type: "function", name: "lookup", parameters: { type: "object", properties: {} } },
        ],
      },
      participants: [{ id: "p_maya", name: "Maya" }],
    },
  });
  expect(created.status).toBe(200);
  const id = created.body.id;
  const program = [
    "let failed = null;",
    "try { await tools.echo__add({ a: 1, b: 2 }); } catch (error) { failed = [error.code, JSON.parse(error.message).error.code]; }",
    "const found = await tools.lookup({});",
    "return { failed, found };",
  ].join("\n");
  upstream.queue({ calls: [{ name: "code_execute", arguments: { code: program } }] }, { text: "Found it." });
  const post = async (events: Record<string, unknown>[]) =>
    (await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events`, { body: { events } })).body.data;

  const first = await post([{ type: "session.input.message", author: "p_maya", content: "Atlas, add and look it up.", reply: "always" }]);
  expect(first.filter((event) => event.item?.type === "mcp_call").map((event) => event.item!.arguments)).toEqual(["not json"]);
  const handed = first.find((event) => event.item?.type === "function_call")!.item!;
  expect(first.at(-1)!.type).toBe("session.requires_action");

  const second = await post([{ type: "session.input.tool_result", call_id: handed.call_id, output: JSON.stringify("alpha") }]);
  const returned = second.find((event) => event.item?.type === "rally:code_call" && event.item.status === "completed")!.item!;
  expect(JSON.parse(String(returned.output))).toEqual({ failed: ["tool_error", "invalid_arguments"], found: "alpha" });
  expect(second.map((event) => event.type)).toContain("session.turn.completed");

  expect(checked).toEqual([
    { name: "echo__add", arguments: '{"a":1,"b":2}' },
    { name: "lookup", arguments: "{}" },
  ]);
  expect(mcp.calls).toEqual([]);
  const log = (await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events?after=0`)).body.data;
  expect(log.filter((event) => event.item?.type === "mcp_call")).toHaveLength(1);
});
