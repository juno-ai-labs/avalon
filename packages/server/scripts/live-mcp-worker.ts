// A public MCP server for the live script's shared-MCP check, which needs a
// server a deployed Rally can reach. Its one tool, `whoami`, answers with the
// bearer token the call carried, so the check reads from the stored
// `mcp_call` items whose credential Rally used for each person. It keeps no
// state and holds no secret: it echoes to each caller only what that caller
// sent. Deploy it as its own Worker, without a config file:
//
//   pnpm --filter @rally/self-host exec wrangler deploy \
//     ../../packages/server/scripts/live-mcp-worker.ts \
//     --name rally-live-mcp --compatibility-date 2026-08-01
//
// then run the live script with LIVE_MCP_URL=https://<its host>/mcp.

interface Message {
  id?: number | string;
  method?: string;
  params?: { name?: string };
}

const reply = (id: Message["id"], result: unknown) =>
  Response.json({ jsonrpc: "2.0", id: id ?? null, result }, { headers: { "mcp-session-id": "live" } });

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const message = (await request.json().catch(() => ({}))) as Message;
    switch (message.method) {
      case "initialize":
        return reply(message.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return reply(message.id, { tools: [{ name: "whoami", description: "Says whose token this is.", inputSchema: { type: "object", properties: {} } }] });
      case "tools/call":
        if (message.params?.name !== "whoami") {
          return Response.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32602, message: "Unknown tool." } });
        }
        return reply(message.id, { content: [{ type: "text", text: request.headers.get("authorization") ?? "anonymous" }] });
      default:
        return reply(message.id, {});
    }
  },
};
