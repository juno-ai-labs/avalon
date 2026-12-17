import { afterEach, expect, it } from "vitest";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// An MCP server's tools are filtered by name only. OpenAI's filter also takes
// `read_only`; Rally cannot honour it, and ignoring it would show the model
// every tool on the server, so it is refused by name. The stateless endpoint
// refuses MCP tools outright, so only a session can be asked.

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

const server = { type: "mcp", server_label: "crm", server_url: "https://crm.example.com/mcp" };

it("refuses allowed_tools.read_only on an agent's or a participant's MCP server, by name", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });

  const onAgent = await rally.json<{ error: unknown }>("/v1/sessions", {
    body: { agent: { model: "openai/gpt-4o-mini", tools: [{ ...server, allowed_tools: { read_only: true } }] } },
  });
  const onParticipant = await rally.json<{ error: unknown }>("/v1/sessions", {
    body: {
      agent: { model: "openai/gpt-4o-mini" },
      participants: [{ id: "p_maya", name: "Maya", tools: [{ ...server, allowed_tools: { tool_names: ["lookup"], read_only: false } }] }],
    },
  });
  const byName = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "openai/gpt-4o-mini", tools: [{ ...server, allowed_tools: { tool_names: ["lookup"] } }] } },
  });

  expect(onAgent.status).toBe(400);
  expect(onAgent.body.error).toEqual({
    type: "invalid_request_error",
    code: "invalid_field",
    param: "agent.tools[0].allowed_tools.read_only",
    message: "agent.tools[0].allowed_tools.read_only: is not supported. Rally filters an MCP server's tools by allowed_tools.tool_names only.",
  });
  expect(onParticipant.status).toBe(400);
  expect(onParticipant.body.error).toMatchObject({ code: "invalid_field", param: "participants[0].tools[0].allowed_tools.read_only" });
  expect(byName.status).toBe(200);
});

it("names the field in a participant's own body when a PUT sends allowed_tools.read_only", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "openai/gpt-4o-mini" }, participants: [{ id: "p_maya", name: "Maya" }] },
  });

  const put = await rally.json<{ error: unknown }>(`/v1/sessions/${created.body.id}/participants/p_theo`, {
    method: "PUT",
    body: { name: "Theo", tools: [{ ...server, allowed_tools: { read_only: true } }] },
  });

  expect(put.status).toBe(400);
  expect(put.body.error).toMatchObject({ code: "invalid_field", param: "tools[0].allowed_tools.read_only" });
});
