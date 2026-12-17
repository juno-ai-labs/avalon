import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { EchoMcpServer } from "./helpers/mcp";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

let db: pg.Client;
beforeAll(async () => {
  db = new pg.Client({ connectionString: inject("databaseUrl") });
  await db.connect();
});
afterAll(async () => {
  await db.end();
});

async function setUp() {
  const upstream = await new FakeUpstream().start();
  const mcp = await new EchoMcpServer().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() }, { stop: () => mcp.stop() });
  return { upstream, mcp, rally };
}

/**
 * Every row the store keeps for a session, as text, by table, so a test can
 * search all of it for a secret. Each table of the migrations that holds a
 * session's rows is here, the receipts that hold MCP outputs and errors
 * included.
 */
async function storedRows(sessionId: string): Promise<Record<string, string[]>> {
  const tables = [
    "rally_sessions",
    "rally_participants",
    "rally_credentials",
    "rally_events",
    "rally_client_events",
    "rally_turns",
    "rally_pending_calls",
    "rally_tool_receipts",
  ];
  const rows: Record<string, string[]> = {};
  for (const table of tables) {
    const column = table === "rally_sessions" ? "id" : "session_id";
    const result = await db.query<{ row: string }>(`SELECT row_to_json(t)::text AS row FROM ${table} t WHERE ${column} = $1`, [sessionId]);
    rows[table] = result.rows.map((entry) => entry.row);
  }
  return rows;
}

async function credentialRows(sessionId: string): Promise<{ participant_id: string; ciphertext: string | null }[]> {
  const result = await db.query<{ participant_id: string; ciphertext: string | null }>(
    `SELECT participant_id, ciphertext FROM rally_credentials WHERE session_id = $1 ORDER BY participant_id`,
    [sessionId],
  );
  return result.rows;
}

const agent = { model: "deepseek/deepseek-v4.1-flash-1214", instructions: "You help a team.", addressing: { agent_name: "Atlas" } };

describe("MCP tokens and header values are write-only", () => {
  it("never returns a token or a header value, from any route or stream, and stores neither in plaintext", async () => {
    const { rally, upstream, mcp } = await setUp();
    // Each secret is a distinct literal, so a leak names the route that leaked it.
    const secrets = [
      "agent-token-create",
      "agent-header-create",
      "maya-token-create",
      "maya-header-create",
      "agent-token-update",
      "agent-header-update",
      "theo-token-put",
      "theo-header-put",
    ];
    const bodies: string[] = [];

    const created = await rally.json<{ id: string; agent: { tools: unknown[] }; participants: { tools: unknown[] }[] }>("/v1/sessions", {
      body: {
        agent: {
          ...agent,
          tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "agent-token-create", headers: { "x-api-key": "agent-header-create" } }],
        },
        participants: [
          {
            id: "p_maya",
            name: "Maya",
            tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "maya-token-create", headers: { "x-team": "maya-header-create" } }],
          },
        ],
      },
    });
    expect(created.status).toBe(200);
    const id = created.body.id;
    bodies.push(JSON.stringify(created.body));
    expect(created.body.agent.tools).toEqual([{ type: "mcp", server_label: "echo", server_url: mcp.url }]);
    expect(created.body.participants[0]!.tools).toEqual([{ type: "mcp", server_label: "echo", server_url: mcp.url }]);

    bodies.push(JSON.stringify((await rally.json(`/v1/sessions/${id}`)).body));

    const updated = await rally.json<{ agent: { tools: unknown[] } }>(`/v1/sessions/${id}`, {
      body: {
        agent: {
          ...agent,
          tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "agent-token-update", headers: { "x-api-key": "agent-header-update" } }],
        },
      },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.agent.tools).toEqual([{ type: "mcp", server_label: "echo", server_url: mcp.url }]);
    bodies.push(JSON.stringify(updated.body));

    const put = await rally.json<{ tools: unknown[] }>(`/v1/sessions/${id}/participants/p_theo`, {
      method: "PUT",
      body: {
        name: "Theo",
        tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "theo-token-put", headers: { "x-team": "theo-header-put" } }],
      },
    });
    expect(put.status).toBe(200);
    expect(put.body.tools).toEqual([{ type: "mcp", server_label: "echo", server_url: mcp.url }]);
    bodies.push(JSON.stringify(put.body));

    // A streamed turn that lists the server's tools and calls one with Maya's credential.
    upstream.queue({ calls: [{ name: "echo__add", arguments: { a: 1, b: 2 } }] }, { text: "It is 3." });
    const streamed = await rally.request(`/v1/sessions/${id}/events`, {
      stream: true,
      body: { events: [{ type: "session.input.message", id: "evt_client_add", author: "p_maya", content: "Atlas, add 1 and 2.", reply: "always" }] },
    });
    const sse = await streamed.text();
    expect(sse).toContain('"type":"mcp_call"');
    bodies.push(sse);
    expect(mcp.calls).toEqual([{ name: "add", authorization: "Bearer maya-token-create" }]);

    const listed = await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events`);
    expect(listed.body.data.map((event) => event.type)).toContain("session.turn.completed");
    bodies.push(JSON.stringify(listed.body));

    // The model was sent the tool list, never a credential.
    bodies.push(JSON.stringify(upstream.responses));

    for (const body of bodies) for (const secret of secrets) expect(body).not.toContain(secret);

    // The echo server's `add` answers with the sum, so no secret is in an output by design; one there is Rally's leak.
    const stored = await storedRows(id);
    expect(stored.rally_client_events).toEqual([`{"session_id":"${id}","client_id":"evt_client_add"}`]);
    expect(stored.rally_tool_receipts!.map((row) => (JSON.parse(row) as { name: string; result: unknown }))).toMatchObject([
      { name: "echo__add", result: { output: "3", isError: false } },
    ]);
    const text = Object.values(stored).flat().join("\n");
    for (const secret of secrets) expect(text).not.toContain(secret);
    const credentials = await credentialRows(id);
    expect(credentials.map((row) => row.participant_id)).toEqual(["", "p_maya", "p_theo"]);
    for (const row of credentials) expect(row.ciphertext).toMatch(/^v1\./u);
  });
});

describe("the agent's shared MCP credential", () => {
  it("serves a participant with no entry of their own, never one who has an entry, and their row goes when they leave", async () => {
    const { rally, upstream, mcp } = await setUp();
    const created = await rally.json<{ id: string }>("/v1/sessions", {
      body: {
        agent: { ...agent, tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "shared-token" }] },
        participants: [
          { id: "p_maya", name: "Maya", tools: [{ type: "mcp", server_label: "echo", server_url: mcp.url, authorization: "maya-token" }] },
          { id: "p_theo", name: "Theo" },
        ],
      },
    });
    expect(created.status).toBe(200);
    const id = created.body.id;

    const ask = async (author: string) => {
      upstream.queue({ calls: [{ name: "echo__whoami" }] }, { text: "done" });
      const posted = await rally.json<{ data: Event[] }>(`/v1/sessions/${id}/events`, {
        body: { events: [{ type: "session.input.message", author, content: "Atlas, who am I?", reply: "always" }] },
      });
      expect(posted.status).toBe(200);
      return posted.body.data.find((event) => (event.item as { type?: string } | undefined)?.type === "mcp_call")!.item;
    };

    expect(await ask("p_theo")).toMatchObject({ output: "Bearer shared-token", credential: "shared", on_behalf_of: "p_theo" });
    expect(await ask("p_maya")).toMatchObject({ output: "Bearer maya-token", credential: "participant", on_behalf_of: "p_maya" });
    expect(mcp.calls.map((call) => call.authorization)).toEqual(["Bearer shared-token", "Bearer maya-token"]);

    expect((await credentialRows(id)).map((row) => row.participant_id)).toEqual(["", "p_maya"]);
    const left = await rally.json(`/v1/sessions/${id}/participants/p_maya`, { method: "DELETE" });
    expect(left.status).toBe(200);
    expect((await credentialRows(id)).map((row) => row.participant_id)).toEqual([""]);
  });
});
