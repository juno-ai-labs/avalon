#!/usr/bin/env node
// Starts and stops a throwaway Postgres for development and tests, in a data
// directory of its own, on its own port. Prints the connection string.
//
//   node scripts/local-postgres.mjs start   # initdb on first use, then start
//   node scripts/local-postgres.mjs stop
//
// RALLY_PG_DIR and RALLY_PG_PORT override the defaults. Postgres refuses to run
// as root, so as root the commands run as the `postgres` user.

import { execFileSync } from "node:child_process";
import { chownSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PORT = 54329;

function binDir() {
  try {
    return execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
  } catch {
    const root = "/usr/lib/postgresql";
    if (existsSync(root)) {
      const versions = readdirSync(root).sort((left, right) => Number(right) - Number(left));
      if (versions[0]) return join(root, versions[0], "bin");
    }
    throw new Error("No Postgres found. Install Postgres 16 or later, or set DATABASE_URL to a database you run.");
  }
}

function runAsOwner(command, args) {
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  if (isRoot) return execFileSync("runuser", ["-u", "postgres", "--", command, ...args], { encoding: "utf8", stdio: "pipe" });
  return execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });
}

function settings(options = {}) {
  return {
    dir: options.dir ?? process.env.RALLY_PG_DIR ?? join(tmpdir(), "rally-postgres"),
    port: Number(options.port ?? process.env.RALLY_PG_PORT ?? DEFAULT_PORT),
  };
}

/** Starts the cluster, creating it on first use. Returns its connection string. */
export function startPostgres(options = {}) {
  const { dir, port } = settings(options);
  const bin = binDir();
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  if (!existsSync(join(dir, "PG_VERSION"))) {
    mkdirSync(dir, { recursive: true });
    if (isRoot) {
      const uid = Number(execFileSync("id", ["-u", "postgres"], { encoding: "utf8" }).trim());
      const gid = Number(execFileSync("id", ["-g", "postgres"], { encoding: "utf8" }).trim());
      chownSync(dir, uid, gid);
    }
    runAsOwner(join(bin, "initdb"), ["-D", dir, "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
  }
  let running;
  try {
    runAsOwner(join(bin, "pg_ctl"), ["-D", dir, "status"]);
    running = true;
  } catch {
    running = false;
  }
  if (!running) {
    runAsOwner(join(bin, "pg_ctl"), ["-D", dir, "-l", join(dir, "server.log"), "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1`, "-w", "start"]);
  }
  return `postgres://postgres@127.0.0.1:${port}/postgres`;
}

export function stopPostgres(options = {}) {
  const { dir } = settings(options);
  if (!existsSync(join(dir, "PG_VERSION"))) return;
  try {
    runAsOwner(join(binDir(), "pg_ctl"), ["-D", dir, "-m", "fast", "-w", "stop"]);
  } catch {
    // Not running.
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const command = process.argv[2];
  if (command === "start") console.log(startPostgres());
  else if (command === "stop") stopPostgres();
  else {
    console.error("Usage: node scripts/local-postgres.mjs start|stop");
    process.exit(2);
  }
}
