import { afterEach, expect, it } from "vitest";
import type { ToolCallCheck } from "../src/config";
import { inProcessLoader } from "./helpers/code-loader";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

it("logs a refusal inside a program as a rally:refused_call once, and asks beforeToolCall once per call across reruns", async () => {
  const upstream = await new FakeUpstream().start();
  const checked: Pick<ToolCallCheck, "name" | "arguments">[] = [];
  const rally = await startRally({
    upstream,
    config: {
      codeLoader: () => inProcessLoader(),
      beforeToolCall: (call) => {
        checked.push({ name: call.name, arguments: call.arguments });
        return { arguments: JSON.stringify({ q: "rewritten" }) };
      },
    },
  });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const fn = (name: string) => ({ type: "function", name, parameters: { type: "object", properties: {} } });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: [{ type: "rally:code" }, fn("lookup")] },
      participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo", tools: [fn("theo_notes")] }],
    },
  });
  const id = created.body.id;
  const program = [
    "let refused = null;",
    "try { await tools.theo_notes({}); } catch (error) { refused = JSON.parse(error.message).error.code; }",
    "const found = await tools.lookup({ q: 'x' });",
    "return { refused, found };",
  ].join("\n");
  upstream.queue({ calls: [{ name: "code_execute", arguments: { code: program } }] }, { text: "Found it." });
  const post = async (events: Record<string, unknown>[]) =>
    (await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events`, { body: { events } })).body.data;

  const first = await post([{ type: "session.input.message", author: "p_maya", content: "Atlas, look it up.", reply: "always" }]);
  const codeCall = first.find((event) => event.item?.type === "rally:code_call")!.item!;
  expect(first.filter((event) => event.item?.type === "rally:refused_call").map((event) => event.item)).toEqual([
    expect.objectContaining({ name: "theo_notes", code: "tool_belongs_to_another_participant", on_behalf_of: "p_maya", parent_id: codeCall.id }),
  ]);
  const handed = first.find((event) => event.item?.type === "function_call")!.item!;
  expect(handed).toMatchObject({ name: "lookup", arguments: '{"q":"rewritten"}', parent_id: codeCall.id });
  expect(first.at(-1)!.type).toBe("session.requires_action");

  const second = await post([{ type: "session.input.tool_result", call_id: handed.call_id, output: JSON.stringify("alpha") }]);
  const returned = second.find((event) => event.item?.type === "rally:code_call")!.item!;
  // The program that returned is the one that waited: one id, which its calls name as their parent.
  expect(returned.id).toBe(codeCall.id);
  expect(JSON.parse(String(returned.output))).toEqual({ refused: "tool_belongs_to_another_participant", found: "alpha" });
  expect(second.map((event) => event.type)).toContain("session.turn.completed");

  expect(checked).toEqual([{ name: "lookup", arguments: '{"q":"x"}' }]);
  const log = (await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events?after=0`)).body.data;
  expect(log.filter((event) => event.item?.type === "rally:refused_call")).toHaveLength(1);
});
