#!/usr/bin/env node
/**
 * Runs the docs site's code samples, exactly as the site shows them, against
 * the SDK test server (the real server over Postgres with a scripted model).
 *
 *   node apps/docs/scripts/run-samples.mjs [curl|typescript|python|go|rust|ruby ...]
 *
 * With no language it runs them all. Each language needs its own toolchain,
 * the same one its SDK's tests need.
 *
 * The scripted model calls a tool only when a message says `call <tool>`, and
 * a sample's message should read like a person wrote it. So the samples talk
 * to a small proxy that swaps the messages in SCRIPT for the scripted ones,
 * and the example MCP address for the test server's echo server.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SAMPLES = join(ROOT, "apps/docs/samples");

const SCRIPT = {
  "Theo, did the launch email go out?": "Theo, did the launch email go out? (people)",
  "Atlas, am I free at noon?": "call read_calendar",
  "Atlas, what is on my calendar today?": "call whoami",
  "Atlas, what is on Maya's calendar?": "call whoami",
  "Atlas, file a ticket for the demo.": "call create_ticket",
};

/** What every language must print for a sample; curl prints the wire's JSON, so its own list. */
const EXPECTED = {
  quickstart: { sdk: ["Echo: Atlas, what is 17 times 23?"], curl: ['"text":"Echo: Atlas, what is 17 times 23?"'] },
  streaming: { sdk: ["Echo: Write a haiku about Postgres.", "cost: "], curl: ["event: response.output_text.delta", "event: response.completed"] },
  "no-reply": { sdk: ["No reply: people"], curl: ['"type":"rally:no_reply"', '"reason":"people"'] },
  "function-calls": { sdk: ["Result: p_theo is free from 12:00 to 13:30"], curl: ['"on_behalf_of":"p_theo"', "Result: p_theo is free from 12:00 to 13:30"] },
  compact: { sdk: ["Echo: Atlas, what is left to do?"], curl: ['"type":"compaction"', "Atlas, what is left to do?"] },
  session: { sdk: ["sess_", "Echo: Atlas, what should we do first?"], curl: ['"object":"session"', "Echo: Atlas, what should we do first?"] },
  "personal-tools": {
    sdk: ["whoami ran for p_maya", "Refused: tool_belongs_to_another_participant"],
    curl: ['"type":"mcp_call"', '"code":"tool_belongs_to_another_participant"'],
  },
  "session-functions": { sdk: ["Running create_ticket for p_maya", "Result: Filed as TICKET-42"], curl: ["session.requires_action", "Result: Filed as TICKET-42"] },
  "session-streaming": { sdk: ["Echo: Atlas, summarize the plan.", "cost: "], curl: ["event: session.turn.output_text.delta", "event: session.turn.completed"] },
  "session-lifecycle": {
    sdk: ["idle 0", "budget: 5", "joined: Ines", "removed: true", "session.participant.joined", "deleted: true"],
    curl: ['"object":"session"', '"object":"list"', '"limit":5', "session.participant.joined", '"object":"session.participant.deleted"', '"object":"session.deleted"'],
  },
  errors: { sdk: ["400 invalid_field model"], curl: ["400 Bad Request", '"param":"model"'], curlExit: 22 },
  retries: { sdk: ["Echo: Say hello."], curl: ["Echo: Say hello."] },
};

const LANGUAGES = {
  curl: { run: (name) => ["bash", ["-e", "-o", "pipefail", join(SAMPLES, "curl", `${name}.sh`)]] },
  typescript: { run: (name) => ["node", [join(SAMPLES, "typescript", `${name}.ts`)]] },
  python: { run: (name) => ["uv", ["run", "--locked", "--project", join(ROOT, "sdks/python"), "python", join(SAMPLES, "python", `${name}.py`)]] },
  ruby: { run: (name) => ["ruby", ["-I", join(ROOT, "sdks/ruby/lib"), join(SAMPLES, "ruby", `${name}.rb`)]] },
  go: {
    build: (out) => ["go", ["build", "-o", `${out}/`, "./..."], join(SAMPLES, "go")],
    run: (name, out) => [join(out, name), []],
  },
  // The SDK's own target directory, so the two share their compiled dependencies.
  rust: {
    build: () => ["cargo", ["build", "--locked"], join(SAMPLES, "rust")],
    run: (name) => [join(ROOT, "sdks/rust/target/debug", name), []],
  },
};

function execute(command, args, { cwd, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, CARGO_TARGET_DIR: join(ROOT, "sdks/rust/target"), ...env } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolve({ code: 1, output: String(error) }));
    child.on("close", (code) => resolve({ code, output }));
  });
}

async function startServer() {
  const child = spawn("pnpm", ["--silent", "--filter", "@rally/server", "sdk-test-server"], { cwd: ROOT, stdio: ["pipe", "pipe", "inherit"] });
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith("{")) return { ...JSON.parse(line), stop: () => new Promise((resolve) => { child.on("close", resolve); child.stdin.end(); }) };
  }
  throw new Error("The SDK test server exited before it was ready.");
}

async function startProxy(target) {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = Buffer.concat(chunks).toString("utf8").replaceAll("https://mcp.example.com/calendar", target.mcpUrl);
    for (const [said, scripted] of Object.entries(SCRIPT)) body = body.replaceAll(JSON.stringify(said), JSON.stringify(scripted));
    const { host: _host, "content-length": _length, connection: _connection, "transfer-encoding": _encoding, expect: _expect, ...headers } = request.headers;
    const answer = await fetch(target.url + request.url, { method: request.method, headers, ...(body ? { body } : {}) });
    response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
    Readable.fromWeb(answer.body).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}

const languages = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(LANGUAGES);
for (const language of languages) {
  if (!LANGUAGES[language]) throw new Error(`Unknown language ${language}. Known: ${Object.keys(LANGUAGES).join(", ")}.`);
}

const listed = Object.keys(EXPECTED).sort().join();
const present = (await readdir(join(SAMPLES, "curl"))).filter((file) => !file.startsWith("_")).map((file) => file.replace(/\.sh$/u, "")).sort().join();
if (listed !== present) throw new Error(`EXPECTED and samples/curl differ.\nEXPECTED: ${listed}\nsamples:  ${present}`);

const out = await mkdtemp(join(tmpdir(), "rally-samples-"));
// curl exits 0 on a 4xx or 5xx unless told otherwise, and a sample a reader copies should not have to say so.
await writeFile(join(out, ".curlrc"), "fail-with-body\n");
const server = await startServer();
const proxy = await startProxy(server);
const env = { RALLY_BASE_URL: proxy.url, RALLY_API_KEY: server.apiKey, MAYA_CALENDAR_TOKEN: "maya-token", CURL_HOME: out };
let failures = 0;
try {
  await Promise.all(languages.map(async (language) => {
    const { build, run } = LANGUAGES[language];
    if (build) {
      const [command, args, cwd] = build(out);
      const built = await execute(command, args, { cwd });
      if (built.code !== 0) {
        failures += 1;
        console.error(`FAIL ${language} does not build\n${built.output}`);
        return;
      }
    }
    for (const [name, expected] of Object.entries(EXPECTED)) {
      const [command, args] = run(name, out);
      const { code, output } = await execute(command, args, { cwd: out, env });
      const missing = expected[language === "curl" ? "curl" : "sdk"].filter((text) => !output.toLowerCase().includes(text.toLowerCase()));
      const wanted = (language === "curl" && expected.curlExit) || 0;
      if (code === wanted && missing.length === 0) {
        console.log(`ok   ${language}/${name}`);
        continue;
      }
      failures += 1;
      console.error(`FAIL ${language}/${name}: exit ${code}, missing ${JSON.stringify(missing)}\n${output}`);
    }
  }));
} finally {
  proxy.stop();
  await server.stop();
  await rm(out, { recursive: true });
}
process.exitCode = failures === 0 ? 0 : 1;
