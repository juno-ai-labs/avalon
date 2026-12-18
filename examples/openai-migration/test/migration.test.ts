import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const exampleDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
let server: ChildProcessWithoutNullStreams;
let env: NodeJS.ProcessEnv;

/** The real Rally server with a scripted model, reached through the OpenAI SDK's own variables. */
beforeAll(async () => {
  server = spawn("pnpm", ["--silent", "--filter", "@rally/server", "sdk-test-server"], { cwd: repoRoot });
  const first = await new Promise<string>((resolve, reject) => {
    createInterface({ input: server.stdout }).once("line", resolve);
    server.once("exit", (code) => reject(new Error(`sdk-test-server exited with ${code}`)));
  });
  const { url, apiKey } = JSON.parse(first) as { url: string; apiKey: string };
  env = { ...process.env, OPENAI_BASE_URL: `${url}/v1`, OPENAI_API_KEY: apiKey, MODEL: "m" };
}, 60_000);

afterAll(() => {
  server.stdin.end();
});

/** Runs a program, typing each line only once the previous one has been answered or let pass. */
async function run(program: string, args: string[], lines: string[]): Promise<string> {
  const child = spawn(process.execPath, [program, ...args], { cwd: exampleDir, env });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  for (const line of lines) {
    child.stdin.write(`${line}\n`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  child.stdin.end();
  await exited;
  return output;
}

it("runs the one-person OpenAI SDK app on Rally by changing only its environment", async () => {
  const output = await run("src/before.ts", [], ["Hello there", "What is my next meeting? call next_meeting"]);
  expect(output).toBe("Assistant: Echo: Hello there\nAssistant: Result: Design review at 14:00\n");
}, 30_000);

it("answers a person who talks to the agent, and stays quiet when people talk to each other", async () => {
  const output = await run("src/after.ts", ["Maya", "Theo"], [
    "Maya: Theo, lunch at noon? (people)",
    "Theo: Atlas, where should we go?",
    "Maya: Sounds good (people)",
  ]);
  expect(output).toBe("Atlas: Echo: Atlas, where should we go?\n");
}, 30_000);

it("runs each function call as the person it acts for", async () => {
  // The test server's model calls a tool when a message says `call <tool>`.
  const output = await run("src/after.ts", ["Maya", "Theo"], [
    "Theo: Atlas, call next_meeting",
    "Maya: Atlas, call next_meeting",
  ]);
  expect(output).toBe("Atlas: Result: 1:1 with Sam at 16:00\nAtlas: Result: Design review at 14:00\n");
}, 30_000);
