import { createServer } from "node:http";
import type { Server } from "node:http";

/**
 * A test MCP server over Streamable HTTP. `whoami` answers with the bearer
 * token the call carried, so a test sees whose credential Rally used;
 * `add` adds two numbers. Every `tools/call` is counted, and every request's
 * method is recorded in the order it arrived.
 */
export class EchoMcpServer {
  readonly calls: { name: string; authorization: string | null }[] = [];
  /** Every request's JSON-RPC method, as it arrived. */
  readonly requests: string[] = [];
  /**
   * Holds the answer to every request of these methods until its promise
   * settles; one that never settles is a server that never answers.
   */
  hold: Record<string, Promise<unknown>> = {};
  /** Requests of each method that arrived and are not yet answered. */
  readonly open: Record<string, number> = {};
  /** Set to make every request answer this status. */
  failWith: number | null = null;
  /** Set to answer every `tools/call` with a 307 to this URL. */
  redirectCallsTo: string | null = null;
  private server: Server | null = null;
  url = "";

  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => void (async () => {
        if (this.failWith !== null) {
          response.writeHead(this.failWith);
          response.end();
          return;
        }
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, number> } };
        this.requests.push(message.method);
        const held = this.hold[message.method];
        if (held) {
          this.open[message.method] = (this.open[message.method] ?? 0) + 1;
          await held;
          this.open[message.method]! -= 1;
        }
        const reply = (result: unknown) => {
          response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "test-session" });
          response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
        };
        switch (message.method) {
          case "initialize":
            reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } });
            return;
          case "notifications/initialized":
            response.writeHead(202);
            response.end();
            return;
          case "tools/list":
            reply({
              tools: [
                { name: "whoami", description: "Says whose token this is.", inputSchema: { type: "object", properties: {} } },
                { name: "add", description: "Adds a and b.", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } } },
              ],
            });
            return;
          case "tools/call": {
            if (this.redirectCallsTo !== null) {
              response.writeHead(307, { location: this.redirectCallsTo });
              response.end();
              return;
            }
            const authorization = request.headers.authorization ?? null;
            this.calls.push({ name: String(message.params?.name), authorization });
            if (message.params?.name === "whoami") {
              reply({ content: [{ type: "text", text: authorization ?? "anonymous" }] });
              return;
            }
            const args = message.params?.arguments ?? {};
            reply({ content: [{ type: "text", text: String((args.a ?? 0) + (args.b ?? 0)) }] });
            return;
          }
          default:
            reply({});
        }
      })());
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/mcp`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server?.closeAllConnections();
      this.server?.close(() => resolve());
    });
  }
}
