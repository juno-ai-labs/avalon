import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestPlatform } from "./helpers";
import { startPlatform } from "./helpers";

let platform: TestPlatform;

beforeAll(async () => {
  platform = await startPlatform();
});

afterAll(async () => {
  await platform.close();
});

describe("MCP servers on the hosted platform", () => {
  it("refuses a server on a private address, naming the field, on create and on a participant's put", async () => {
    const ada = await platform.signUp("ada");
    await platform.credit(ada.token, 1_000);
    const privateServer = { type: "mcp", server_label: "warehouse", server_url: "http://10.0.0.5/mcp" };

    const created = await platform.api(ada.key, "/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya", tools: [privateServer] }] },
    });
    expect(created.status).toBe(400);
    expect(created.body.error).toMatchObject({ code: "mcp_server_not_public", param: "participants[0].tools[0].server_url" });

    const session = await platform.api<{ id: string }>(ada.key, "/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }] },
    });
    expect(session.status).toBe(200);
    const put = await platform.api(ada.key, `/v1/sessions/${session.body.id}/participants/p_theo`, {
      method: "PUT",
      body: { name: "Theo", tools: [{ ...privateServer, server_url: "http://localhost:8080/mcp" }] },
    });
    expect(put.status).toBe(400);
    expect(put.body.error).toMatchObject({ code: "mcp_server_not_public", param: "tools[0].server_url" });
  });
});
