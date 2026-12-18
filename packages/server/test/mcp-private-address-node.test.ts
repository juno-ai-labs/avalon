import type { LookupFunction } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { publicAddressFetch } from "../src/node";
import { EchoMcpServer } from "./helpers/mcp";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A public-looking name that resolves to a private address. Real DNS cannot
// be made to answer that here, so the resolver is the one double: every name
// resolves to loopback, where the test MCP server listens.
const toLoopback = ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
}) as unknown as LookupFunction;

const running: { stop(): Promise<void> }[] = [];
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  warn.mockRestore();
  for (const thing of running.splice(0).reverse()) await thing.stop();
});

describe("publicAddressFetch on Node", () => {
  it("refuses an MCP server whose name resolves to a private address, before any request reaches it", async () => {
    const upstream = await new FakeUpstream().start();
    const mcp = await new EchoMcpServer().start();
    const rally = await startRally({ upstream, config: { allowPrivateMcpAddresses: false, fetchMcp: publicAddressFetch(toLoopback) } });
    running.push({ stop: () => upstream.stop() }, { stop: () => mcp.stop() }, { stop: () => rally.close() });
    const serverUrl = mcp.url.replace("127.0.0.1", "mcp.example.test");

    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: {
        agent: { model: "deepseek/deepseek-v4.1-flash-1214" },
        participants: [{ id: "p_maya", name: "Maya", tools: [{ type: "mcp", server_label: "echo", server_url: serverUrl, authorization: "maya-token" }] }],
      },
    });
    expect(created.status).toBe(200);
    upstream.queue({ text: "done" });
    const asked = await rally.json(`/v1/sessions/${created.body.id}/events`, {
      body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, go.", reply: "always" }] },
    });
    expect(asked.status).toBe(200);
    await rally.drain();

    expect(mcp.requests).toEqual([]);
    const listFailures = warn.mock.calls
      .map((call) => JSON.parse(String(call[0])) as Record<string, unknown>)
      .filter((line) => line.event === "rally_mcp_list_failed");
    expect(listFailures.length).toBeGreaterThan(0);
    expect(new Set(listFailures.map((line) => JSON.stringify(line)))).toEqual(
      new Set([JSON.stringify({ event: "rally_mcp_list_failed", server_label: "echo", kind: "unreachable", reason: "private_address" })]),
    );
  });
});
