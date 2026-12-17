/**
 * The Rally server every SDK's end-to-end tests run against: the real server
 * on Node over a fresh, migrated Postgres database, with a scripted model in
 * place of OpenRouter and an echo MCP server. It prints one JSON line,
 * `{"url","apiKey","mcpUrl"}`, then serves until it is signalled or, when
 * stdin is a pipe or socket, until stdin closes, and drops its database on the way out.
 *
 *   pnpm --filter @rally/server sdk-test-server
 *
 * `DATABASE_URL` names a Postgres server to use; otherwise the local cluster
 * from scripts/local-postgres.mjs is started. Each run gets its own database,
 * so several SDK suites can run at once.
 *
 * The scripted model, so tests can drive it from the message text alone:
 *
 * - A message containing `call <tool>` or `call <tool> {"json":"args"}` makes
 *   the model call that tool. An MCP tool may be named without its server
 *   label (`call add {"a":1,"b":2}`).
 * - When the newest input item is a tool result, the model says
 *   `Result: <output>`.
 * - A message containing `slow` makes the model take 1.5 seconds, long
 *   enough to queue another turn behind it or cancel it.
 * - Otherwise the model says `Echo: <the newest message's text>`, in two
 *   streamed pieces.
 * - The addressing model answers "people" for a message containing
 *   `(people)` and "agent" for every other message.
 */
import { fstatSync } from "node:fs";
import pg from "pg";
import { serveNode } from "../src/node";
import { createRallyServer, staticKeys } from "../src/server";
import { migratePostgres } from "../src/store/migrate";
import { closePostgresPools, postgresStore } from "../src/store/postgres";
import { EchoMcpServer } from "../test/helpers/mcp";
import type { Script } from "../test/helpers/upstream";
import { FakeUpstream } from "../test/helpers/upstream";
// @ts-expect-error The repository's own script is plain JavaScript.
import { startPostgres } from "../../../scripts/local-postgres.mjs";

/** Not a secret: the key this throwaway server accepts. */
const API_KEY = "rk_sdk_test";
/** Not a secret: a fixed 32-byte key that encrypts test tokens only. */
const CREDENTIAL_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

type InputItem = { type?: string; role?: string; content?: unknown; output?: unknown };

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : "")).join("");
}

/** The newest user message's words, without the blocks Rally adds (the author trailer, a person's instructions). */
function newestUserText(input: InputItem[]): string {
  const message = input.findLast((item) => (item.type ?? "message") === "message" && item.role === "user");
  return textOf(message?.content).replace(/<(rally_\w+)>[\s\S]*?<\/\1>/gu, "").trim();
}

export const scriptedModel: Script = (body) => {
  const input = (Array.isArray(body.input) ? body.input : []) as InputItem[];
  const newest = input.at(-1);
  if (newest?.type === "function_call_output") return { text: `Result: ${textOf(newest.output) || String(newest.output)}` };
  const text = newestUserText(input);
  const delayMs = /\bslow\b/u.test(text) ? 1500 : 0;
  const call = /\bcall ([\w-]+)(?: (\{.*\}))?/u.exec(text);
  if (call) {
    const tools = (Array.isArray(body.tools) ? body.tools : []) as { name?: string }[];
    const wanted = call[1]!;
    const name = tools.map((tool) => tool.name ?? "").find((tool) => tool === wanted || tool.endsWith(`__${wanted}`)) ?? wanted;
    return { calls: [{ name, arguments: call[2] ? (JSON.parse(call[2]) as Record<string, unknown>) : {} }], delayMs };
  }
  return { text: `Echo: ${text}`, delayMs };
};

async function freshDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const server = process.env.DATABASE_URL ?? (startPostgres() as string);
  const name = `rally_sdk_${process.pid}`;
  const admin = async (sql: string) => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  await migratePostgres(url.toString());
  return { url: url.toString(), drop: () => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}

const database = await freshDatabase();
const upstream = await new FakeUpstream().start();
upstream.fallback = scriptedModel;
upstream.decide = (body) => {
  const judged = (body.state as { messages_to_judge?: Record<string, { text?: string }> }).messages_to_judge ?? {};
  return Object.fromEntries(
    Object.keys(body.questions as object).map((key) => [key, judged[key]?.text?.includes("(people)") ? "people" : "agent"]),
  );
};
const mcp = await new EchoMcpServer().start();
const store = postgresStore(database.url);
const rally = createRallyServer({
  authenticate: staticKeys(() => API_KEY),
  upstream: () => ({ baseUrl: upstream.url, apiKey: "or-test" }),
  store: () => store,
  credentialKey: () => CREDENTIAL_KEY,
  allowPrivateMcpAddresses: true,
  // Usage would print to stdout, which carries only the one JSON line.
  usage: { record: () => undefined },
});
const server = await serveNode((request) => rally.fetch(request, {}), { port: Number(process.env.PORT ?? 0), hostname: "127.0.0.1" });
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
process.stdout.write(`${JSON.stringify({ url: `http://127.0.0.1:${port}`, apiKey: API_KEY, mcpUrl: mcp.url })}\n`);

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.all([upstream.stop(), mcp.stop()]);
  // The store's pool must close first: the FORCE drop terminates its idle
  // clients, and the pool's unhandled 'error' would exit the process with 1.
  await closePostgresPools();
  await database.drop();
  process.exit(0);
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
// A test process that spawns this server holds its stdin: a FIFO from a
// shell pipe, a socket from Node's spawn. When that process exits, stdin
// closes and the server goes with it. A terminal or /dev/null is neither.
const stdin = fstatSync(0);
if (stdin.isFIFO() || stdin.isSocket()) {
  process.stdin.on("end", () => void stop());
  process.stdin.resume();
}
