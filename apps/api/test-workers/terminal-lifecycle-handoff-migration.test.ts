/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { WORKSPACE_DO_SCHEMA_MIGRATIONS } from "../src/durable-objects/workspace-do-schema-migrations";
import { applyDurableObjectSqliteMigrations } from "../src/durable-objects/sqlite-migrations";

const WORKSPACE = "00000000-0000-7000-8000-0000000ac001";
const CANVAS = "00000000-0000-7000-8000-0000000ac002";

/**
 * Upgrade a populated version-155 WorkspaceDO to the current schema, in two
 * object events as production does, and read back its Terminal alarm entries.
 */
async function upgrade(name: string, seed: (sql: SqlStorage) => void) {
  const probe = env.MIGRATION_PROBE_DO!.getByName(name);
  await probe.ping();
  await runInDurableObject(probe, (_instance, state) => {
    applyDurableObjectSqliteMigrations({
      storage: state.storage,
      migrations: WORKSPACE_DO_SCHEMA_MIGRATIONS.filter((migration) => migration.version <= 155),
      component: "workspace_do",
      workerVersionId: "before",
      now: 1,
    });
    const sql = state.storage.sql;
    sql.exec("INSERT INTO workspace_identity VALUES (1, ?, 'global', 'wnam', 1, 1)", WORKSPACE);
    // What the retired Organization sweep could have left in its index.
    sql.exec(
      `INSERT INTO _internal_durable_alarms
         (kind, alarm_key, due_at, repeat_every_ms, retry_at, attempt, payload_json, created_at, updated_at)
       VALUES ('terminal', ?, 5, NULL, 0, 3, NULL, 1, 1)`,
      CANVAS,
    );
    seed(sql);
  });
  return runInDurableObject(probe, (_instance, state) => {
    applyDurableObjectSqliteMigrations({
      storage: state.storage,
      migrations: WORKSPACE_DO_SCHEMA_MIGRATIONS,
      component: "workspace_do",
      workerVersionId: "after",
      now: 2,
    });
    return state.storage.sql.exec<{ kind: string; alarm_key: string }>(
      `SELECT kind, alarm_key FROM _internal_durable_alarms
        WHERE kind IN ('terminal', 'terminal_lifecycle_handoff') ORDER BY kind`,
    ).toArray();
  });
}

function projection(sql: SqlStorage, substreamId: string, nextTerminalActionAt: string | null): void {
  sql.exec(
    `INSERT INTO sidekick_child_projections (sidekick_id, substream_id, source_version, payload_hash, effect_json, updated_at)
     VALUES (?, ?, 1, 'hash', ?, 1)`,
    CANVAS, substreamId, JSON.stringify({ kind: "directory_common", nextTerminalActionAt }),
  );
}

it("hands Terminal lifecycle to the conversations at WorkspaceDO 156 when one holds a sandbox", async () => {
  const entries = await upgrade("terminal-lifecycle-handoff-156-sandbox", (sql) => {
    projection(sql, "0", "2026-11-01T00:00:00.000Z");
    projection(sql, "00000000-0000-7000-8000-0000000ac003", null);
  });
  // The retired kind is gone, and one handoff is queued to ask the
  // conversations to arm their own entries.
  expect(entries).toEqual([{ kind: "terminal_lifecycle_handoff", alarm_key: "workspace" }]);
});

it("queues no handoff at WorkspaceDO 156 when no conversation holds a sandbox", async () => {
  const entries = await upgrade("terminal-lifecycle-handoff-156-none", (sql) => {
    projection(sql, "0", null);
  });
  expect(entries).toEqual([]);
});
