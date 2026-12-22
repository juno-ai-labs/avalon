import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

/** What the test server prints on its one line. */
export interface TestServer {
  url: string;
  apiKey: string;
  mcpUrl: string;
}

declare module "vitest" {
  export interface ProvidedContext {
    rally: TestServer;
  }
}

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/**
 * Starts `pnpm --filter @rally/server sdk-test-server`: the real server over a
 * fresh Postgres database, with a scripted model and an echo MCP server.
 *
 * The server stops, and drops its database, when its stdin closes. Its stdin
 * is this process's pipe, so ending it here, or this process dying, stops the
 * server. A server that exits with anything but 0 fails the run, so a crash on
 * the way out is seen rather than scrolled past.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const server: ChildProcess = spawn("pnpm", ["--silent", "--filter", "@rally/server", "sdk-test-server"], {
    cwd: REPOSITORY_ROOT,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(server, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
  const lines = createInterface({ input: server.stdout! });
  const first = await Promise.race([
    once(lines, "line").then(([line]) => String(line)),
    exited.then(([code]) => {
      throw new Error(`The SDK test server exited (${String(code)}) before printing its address.`);
    }),
  ]);
  project.provide("rally", JSON.parse(first) as TestServer);
  return async () => {
    lines.close();
    server.stdin!.end();
    const [code, signal] = await exited;
    if (code !== 0) throw new Error(`The SDK test server exited with ${signal ?? String(code)} instead of 0 when it stopped.`);
  };
}
