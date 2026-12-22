import { afterEach, describe, expect, it } from "vitest";
import { EchoMcpServer } from "./helpers/mcp";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; item?: Record<string, unknown> };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp() {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  const mcp = await new EchoMcpServer().start();
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() }, { stop: () => mcp.stop() });
  return { upstream, rally, mcp };
}

async function createSession(rally: RunningRally, body: Record<string, unknown>): Promise<string> {
  const created = await rally.json<{ id: string }>("/v1/sessions", { body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, ...body } });
  expect(created.status).toBe(200);
  return created.body.id;
}

async function ask(rally: RunningRally, sessionId: string, author: string): Promise<Event[]> {
  const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${sessionId}/events`, {
    body: { events: [{ type: "session.input.message", author, content: "Atlas, go.", reply: "always" }] },
  });
  expect(response.status).toBe(200);
  return response.body.data;
}

const toolItem = (events: Event[]) =>
  events.find((event) => ["mcp_call", "rally:refused_call"].includes(String(event.item?.type)))!.item!;

describe("MCP calls", () => {
  it("refuses a tool the shared entry's allowed_tools leaves out, naming who may ask, when a participant falls back to it", async () => {
    const { rally, upstream, mcp } = await setUp();
    const id = await createSession(rally, {
      agent: {
        model: "deepseek/deepseek-v4.1-flash-1214",
        tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "shared-token", allowed_tools: ["whoami"] }],
      },
      participants: [
        { id: "p_maya", name: "Maya", tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "maya-token" }] },
        { id: "p_theo", name: "Theo" },
      ],
    });
    upstream.queue({ calls: [{ name: "echo__add", arguments: { a: 1, b: 2 } }] }, { text: "done" });
    upstream.queue({ calls: [{ name: "echo__add", arguments: { a: 1, b: 2 } }] }, { text: "done" });

    expect(toolItem(await ask(rally, id, "p_theo"))).toMatchObject({
      type: "rally:refused_call",
      name: "echo__add",
      code: "tool_belongs_to_another_participant",
      message: "`echo__add` is a personal tool of Maya, and this turn acts for Theo. Do not call it again in this turn. Tell Theo that Maya can ask for this.",
    });
    expect(toolItem(await ask(rally, id, "p_maya"))).toMatchObject({ type: "mcp_call", output: "3", credential: "participant" });
    expect(mcp.calls).toEqual([{ name: "add", authorization: "Bearer maya-token" }]);
  });

  it("does not follow a server's redirect, so its target is never sent the call", async () => {
    const { rally, upstream, mcp } = await setUp();
    const target = await new EchoMcpServer().start();
    running.push({ stop: () => target.stop() });
    mcp.redirectCallsTo = target.url;
    const id = await createSession(rally, {
      participants: [{ id: "p_maya", name: "Maya", tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "maya-token" }] }],
    });
    upstream.queue({ calls: [{ name: "echo__whoami" }] }, { text: "done" });

    const item = toolItem(await ask(rally, id, "p_maya"));
    expect(item).toMatchObject({ type: "mcp_call", output: null });
    expect(JSON.parse(String(item.error))).toEqual({
      error: {
        code: "mcp_error",
        message: "The `echo` server returned an error for `echo__whoami`: The server answered with a redirect (307), which Rally does not follow. Set server_url to the address it redirects to.",
      },
    });
    expect(target.calls).toEqual([]);
  });

  it("sends a token replaced during a turn at that turn's next call", async () => {
    const { rally, upstream, mcp } = await setUp();
    const maya = (token: string) => ({ id: "p_maya", name: "Maya", tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: token }] });
    const id = await createSession(rally, { participants: [maya("first-token")] });
    let replaced: Promise<Response> | null = null;
    upstream.queue(
      { calls: [{ name: "echo__whoami" }] },
      // The token is replaced while the turn's second step is open; the step ends once the replacement is stored.
      () => {
        replaced = rally.request(`/v1/sessions/${id}/participants/p_maya`, { method: "PUT", body: maya("second-token") });
        return { calls: [{ name: "echo__whoami" }], hold: replaced };
      },
      { text: "done" },
    );

    const events = await ask(rally, id, "p_maya");
    expect((await replaced!)?.status).toBe(200);
    expect(events.filter((event) => event.item?.type === "mcp_call").map((event) => event.item!.output)).toEqual([
      "Bearer first-token",
      "Bearer second-token",
    ]);
  });
});
