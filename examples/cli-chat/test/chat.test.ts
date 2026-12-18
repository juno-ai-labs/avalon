import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const exampleDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

let server: ChildProcessWithoutNullStreams;
let env: NodeJS.ProcessEnv;

/** Starts the SDK test server: the real Rally server with a scripted model. */
beforeAll(async () => {
  server = spawn("pnpm", ["--silent", "--filter", "@rally/server", "sdk-test-server"], { cwd: repoRoot });
  const first = await new Promise<string>((resolve, reject) => {
    createInterface({ input: server.stdout }).once("line", resolve);
    server.once("exit", (code) => reject(new Error(`sdk-test-server exited with ${code}`)));
  });
  const { url, apiKey } = JSON.parse(first) as { url: string; apiKey: string };
  env = { ...process.env, RALLY_BASE_URL: url, RALLY_API_KEY: apiKey, RALLY_MODEL: "m" };
}, 60_000);

afterAll(() => {
  server.stdin.end();
});

interface Chat {
  output(): string;
  say(text: string): void;
  waitFor(pattern: RegExp): Promise<RegExpMatchArray>;
  leave(): Promise<void>;
}

function chat(...args: string[]): Chat {
  const child = spawn(process.execPath, ["src/main.ts", ...args], { cwd: exampleDir, env });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return {
    output: () => output,
    say: (text) => child.stdin.write(`${text}\n`),
    async waitFor(pattern) {
      for (let waited = 0; waited < 15_000; waited += 50) {
        const match = output.match(pattern);
        if (match) return match;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`Never printed ${pattern}. Output:\n${output}`);
    },
    leave: () =>
      new Promise((resolve) => {
        child.once("exit", () => resolve());
        child.stdin.end();
      }),
  };
}

const count = (text: string, part: string) => text.split(part).length - 1;

it("lets two people in two terminals talk to each other and to the agent", async () => {
  const maya = chat("--name", "Maya");
  const [, sessionId] = await maya.waitFor(/Started session (\S+)\./u);
  await maya.waitFor(/You are Maya\./u);
  const theo = chat("--name", "Theo", "--session", sessionId!);
  await theo.waitFor(/You are Theo\./u);

  // Said to Maya, not to the agent: both see it marked, and nobody answers it.
  theo.say("Maya, lunch after this? (people)");
  await maya.waitFor(/Theo: Maya, lunch after this\? \(people\) {2}\(to the room\)/u);

  // Said to the agent: Maya watches the answer stream, Theo reads it from the log.
  maya.say("Atlas, hello");
  await maya.waitFor(/Atlas: Echo: Atlas, hello\n/u);
  await theo.waitFor(/Maya: Atlas, hello\n/u);
  await theo.waitFor(/Atlas: Echo: Atlas, hello\n/u);

  // Give the log reader a moment, then check nothing was printed twice.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(count(maya.output(), "Atlas: Echo: Atlas, hello")).toBe(1);
  expect(count(theo.output(), "Atlas: Echo: Atlas, hello")).toBe(1);
  expect(maya.output()).not.toContain("Atlas: Echo: Maya, lunch");
  expect(count(maya.output(), "Theo: Maya, lunch after this?")).toBe(1);

  await Promise.all([maya.leave(), theo.leave()]);
}, 60_000);

it("runs the agent's function call as the person who asked", async () => {
  const maya = chat("--name", "Maya");
  const [, sessionId] = await maya.waitFor(/Started session (\S+)\./u);
  await maya.waitFor(/You are Maya\./u);
  const theo = chat("--name", "Theo", "--session", sessionId!);
  await theo.waitFor(/You are Theo\./u);

  // The test server's model calls a tool when a message says `call <tool>`.
  theo.say("Atlas, call next_meeting");
  await theo.waitFor(/Atlas: Result: 1:1 with Sam at 16:00\n/u);
  await maya.waitFor(/Atlas: Result: 1:1 with Sam at 16:00\n/u);

  maya.say("Atlas, call next_meeting");
  await maya.waitFor(/Atlas: Result: Design review at 14:00\n/u);
  await theo.waitFor(/Atlas: Result: Design review at 14:00\n/u);

  await Promise.all([maya.leave(), theo.leave()]);
}, 60_000);
