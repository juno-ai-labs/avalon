/**
 * The public-name allocator against the real platform D1 migrations.
 *
 * Stubs are security origins, not display labels: a collision must advance,
 * an artifact must keep its first reservation, and an old origin must never be
 * reassigned after deletion.
 */
import { ArtifactHostnameStubSchema, type ArtifactHostnameStub } from "@rally/contracts";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  ensureArtifactHostname,
  randomArtifactHostnameStub,
} from "../src/services/artifact-hostname";
import type { Env } from "../src/env";
import { createTestEnv } from "./helpers/cloudflare-test";
import { platformDatabase } from "./helpers/platform-schema";
import { sqliteD1 } from "./helpers/sqlite-d1";

const ARTIFACT_1 = "00000000-0000-7000-8000-0000000000b1";
const ARTIFACT_2 = "00000000-0000-7000-8000-0000000000b2";
const open: DatabaseSync[] = [];

afterEach(() => { for (const database of open.splice(0)) database.close(); });

function fixture(database = platformDatabase()): { database: DatabaseSync; env: Env } {
  open.push(database);
  return {
    database,
    env: createTestEnv({
      PLATFORM_DB: sqliteD1(database),
      AVALON_REGION: "global",
      APP_ENV: "test",
    }),
  };
}

function sequence(...stubs: string[]): () => ArtifactHostnameStub {
  const queue = stubs.map((stub) => ArtifactHostnameStubSchema.parse(stub));
  return () => {
    const next = queue.shift();
    if (!next) throw new Error("sequence exhausted");
    return next;
  };
}

function reserve(database: DatabaseSync, stub: string, artifactId: string): void {
  database.prepare(
    `INSERT INTO artifact_hostname_routes
       (hostname_stub, region, artifact_id, created_at)
     VALUES (?, 'global', ?, '2026-09-01T00:00:00.000Z')`,
  ).run(stub, artifactId);
}

describe("artifact hostname allocation", () => {
  it("keeps one eight-character stub as its UUID route", async () => {
    const { database, env } = fixture();
    const first = await ensureArtifactHostname(env, { artifactId: ARTIFACT_1 });
    await expect(ensureArtifactHostname(env, { artifactId: ARTIFACT_1 })).resolves.toBe(first);

    expect(first).toMatch(/^[a-z0-9]{8}$/u);
    expect(database.prepare(
      "SELECT hostname_stub FROM artifact_hostname_routes WHERE artifact_id = ?",
    ).get(ARTIFACT_1)).toEqual({ hostname_stub: first });
  });

  it("draws a different stub when another artifact owns the first one", async () => {
    const { database, env } = fixture();
    reserve(database, "aaaa1111", ARTIFACT_1);

    await expect(ensureArtifactHostname(env, { artifactId: ARTIFACT_2 }, Infinity, sequence("aaaa1111", "bbbb2222")))
      .resolves.toBe("bbbb2222");
  });

  it("reports exhaustion when a finite policy value is selected and every candidate collides", async () => {
    const { database, env } = fixture();
    reserve(database, "aaaa1111", ARTIFACT_1);
    reserve(database, "bbbb2222", "00000000-0000-7000-8000-0000000000b3");

    await expect(ensureArtifactHostname(env, { artifactId: ARTIFACT_2 }, 2, sequence("aaaa1111", "bbbb2222")))
      .rejects.toThrow("artifact_hostname_exhausted");
  });

  it("makes a public origin a permanent, immutable tombstone", async () => {
    const { database, env } = fixture();
    const stub = await ensureArtifactHostname(env, { artifactId: ARTIFACT_1 });
    expect(() => database.prepare(
      "UPDATE artifact_hostname_routes SET artifact_id = ? WHERE hostname_stub = ?",
    ).run(ARTIFACT_2, stub)).toThrow(/immutable/iu);
    expect(() => database.prepare(
      "DELETE FROM artifact_hostname_routes WHERE hostname_stub = ?",
    ).run(stub)).toThrow(/permanent tombstones/iu);
  });

  it("keeps four-word routes reserved before random stubs, and refuses any other shape", async () => {
    const database = platformDatabase("0003_configurable_regions.sql");
    reserve(database, "quiet-green-river-stone", ARTIFACT_1);
    database.exec(readFileSync(fileURLToPath(new URL(
      "../../../packages/db/platform-migrations/0004_random_artifact_hostname_stubs.sql",
      import.meta.url,
    )), "utf8"));
    const { env } = fixture(database);

    await expect(ensureArtifactHostname(env, { artifactId: ARTIFACT_1 })).resolves.toBe("quiet-green-river-stone");
    // A longer stub is admitted already, so raising the length needs no migration.
    reserve(database, "k3x9q2mz7w", "00000000-0000-7000-8000-0000000000b4");
    expect(() => reserve(database, "short1", ARTIFACT_2)).toThrow(/CHECK/u);
    expect(() => reserve(database, "UPPER123", ARTIFACT_2)).toThrow(/CHECK/u);
    expect(() => reserve(database, "abcd-123", ARTIFACT_2)).toThrow(/CHECK/u);
  });

  it("draws only consonants and digits, so an address cannot spell a word", () => {
    for (let draw = 0; draw < 200; draw += 1) {
      expect(randomArtifactHostnameStub()).toMatch(/^[b-df-hj-np-tv-z0-9]{8}$/u);
    }
  });
});
