/**
 * The WorkspaceDO migration ledger, one version at a time.
 *
 * A Durable Object's ledger is append-only and hashed: a released version's
 * statements can never change, and a version that inserts a row has to insert
 * it exactly once, for exactly the objects that need it. Both are claims about
 * SQL, so they are proved here against the checked-in statements rather than in
 * the workers suite. `docs/durable-object-alarms.md` is the module document.
 */
import { asWorkspaceId } from "@rally/contracts";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { durableObjectMigrationHash } from "../src/durable-objects/sqlite-migrations";
import { WORKSPACE_DO_SCHEMA_MIGRATIONS } from "../src/durable-objects/workspace-do";

const WORKSPACE_ID = asWorkspaceId("00000000-0000-7000-8000-0000000000a1");

const SCHEDULE_ALARM_VERSION = 4;
const BOOTSTRAP_VERSION = 5;
const RESOURCE_VERSIONING_VERSION = 13;
const VERSION_PROVENANCE_VERSION = 18;
const RESOURCE_SLUG_VERSION = 19;
const DRAFT_RESERVATION_VERSION = 20;
const RESOURCE_PUBLICATION_FENCE_VERSION = 21;
const OPENROUTER_MEMORY_EMBEDDING_VERSION = 23;
const ARTIFACT_REGISTRY_VERSION = 28;
const ARTIFACT_HOSTNAME_VERSION = 29;
const RANDOM_ARTIFACT_HOSTNAME_VERSION = 157;
const RANKING_PENDING_DUE_VERSION = 30;
/** The Thread-owned (`workstream`) Sidekick scope is retired. */
const SIDEKICK_SCOPE_RETIREMENT_VERSION = 136;

/** Apply the ledger's versions in `(after, through]`, the way a deploy does. */
function apply(database: DatabaseSync, through: number, after = 0): void {
  for (const migration of WORKSPACE_DO_SCHEMA_MIGRATIONS) {
    if (migration.version <= after) continue;
    if (migration.version > through) break;
    for (const statement of migration.statements) database.exec(statement);
  }
}

function seedIdentity(database: DatabaseSync): void {
  database.prepare(
    `INSERT INTO workspace_identity
       (id, workspace_id, region, placement_affinity, created_at, updated_at)
     VALUES (1, ?, 'global', 'wnam', 0, 0)`,
  ).run(WORKSPACE_ID);
}

function bootstrapEntries(database: DatabaseSync): { alarm_key: string; due_at: number }[] {
  return database.prepare(
    `SELECT alarm_key, due_at FROM _internal_durable_alarms WHERE kind = 'schedule_bootstrap'`,
  ).all() as { alarm_key: string; due_at: number }[];
}

describe("the WorkspaceDO alarm migrations", () => {
  it("retires receiving while keeping accepted Sidekick instructions and supported triggers", () => {
    const database = new DatabaseSync(":memory:");
    try {
      apply(database, 142);
      seedIdentity(database);
      for (const [id, definition, loadable] of [
        ["instructions", { definitionVersion: 2, triggers: [] }, 1],
        ["legacy", { triggers: [] }, 0],
        ["mail-only", { definitionVersion: 2, triggers: [{ type: "inbound_email" }] }, 0],
        ["mixed", { definitionVersion: 2, triggers: [{ type: "manual" }, { type: "inbound_email" }] }, 0],
      ] as const) {
        database.prepare(`INSERT INTO automation_directory
          (automation_id,workspace_id,author_user_id,source_version,payload_hash,lifecycle,scope,title,description,projected_at,
           accepted_definition_revision, email_address, loadable)
          VALUES (?,?,'author',1,'fixture','active','personal','Helper','Help',1,1,'helper@example.test',?)`)
          .run(id, WORKSPACE_ID, loadable);
        database.prepare(`INSERT INTO sidekick_revisions
          (sidekick_id,definition_revision,definition_json,definition_hash,ready,created_at)
          VALUES (?,1,?,'fixture',1,0)`).run(id, JSON.stringify({ instructions: "Keep these instructions.", ...definition }));
      }
      database.prepare(`INSERT INTO sidekick_runs
        (sidekick_id,run_id,occurrence_key,trigger_json,definition_revision,harness_run_id,state,opening_json,created_at,updated_at)
        VALUES ('mail-only','past-run','past-message',?,1,'past-harness','completed',?,0,1)`)
        .run(JSON.stringify({ kind: "inbound_email", receiptId: "00000000-0000-7000-8000-0000000000a5", occurredAt: 0 }),
          JSON.stringify({ textContent: "Historical evidence", structuredContent: { kind: "inbound_email" }, resourceId: "past-resource" }));
      apply(database, 143, 142);
      expect(database.prepare(`SELECT automation_id, loadable FROM automation_directory ORDER BY automation_id`).all())
        .toEqual([{ automation_id: "instructions", loadable: 1 }, { automation_id: "legacy", loadable: 0 },
          { automation_id: "mail-only", loadable: 0 }, { automation_id: "mixed", loadable: 0 }]);
      const definitions = database.prepare(`SELECT definition_json FROM sidekick_revisions ORDER BY sidekick_id`).all() as { definition_json: string }[];
      expect(definitions.map((row) => JSON.parse(row.definition_json))).toEqual([
        { instructions: "Keep these instructions.", definitionVersion: 2, triggers: [] },
        { instructions: "Keep these instructions.", triggers: [] },
        { instructions: "Keep these instructions.", definitionVersion: 2, triggers: [] },
        { instructions: "Keep these instructions.", definitionVersion: 2, triggers: [{ type: "manual" }] },
      ]);
      const history = database.prepare("SELECT trigger_json, opening_json FROM sidekick_runs WHERE run_id = 'past-run'").get() as
        { trigger_json: string; opening_json: string };
      expect(JSON.parse(history.trigger_json)).toEqual({ kind: "inbound_email", receiptId: "00000000-0000-7000-8000-0000000000a5", occurredAt: 0 });
      expect(JSON.parse(history.opening_json)).toEqual({ textContent: "Historical evidence", structuredContent: { kind: "inbound_email" } });
      expect(() => database.prepare("SELECT email_address FROM automation_directory")).toThrow(/no such column/);
      expect(() => database.prepare("SELECT * FROM sidekick_email_receipts")).toThrow(/no such table/);
      expect(() => database.prepare("SELECT * FROM automation_email_rate_windows")).toThrow(/no such table/);
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally { database.close(); }
  });

  it("wakes only existing active configured Sidekicks when delegated source reconciliation is installed", () => {
    const database = new DatabaseSync(":memory:");
    try {
      apply(database, 129);
      seedIdentity(database);
      for (const [id, lifecycle] of [["00000000-0000-7000-8000-000000001301", "active"],
        ["00000000-0000-7000-8000-000000001302", "paused"], ["00000000-0000-7000-8000-000000001303", "active"]]) {
        database.prepare(`INSERT INTO automation_directory
          (automation_id,workspace_id,author_user_id,source_version,payload_hash,lifecycle,scope,title,description,projected_at)
          VALUES (?,?,'00000000-0000-7000-8000-000000001304',1,'source-fixture',?,'workspace','Source','Source',1)`).run(id!, WORKSPACE_ID, lifecycle!);
      }
      database.prepare("UPDATE automation_directory SET region='global',evaluator_projection_json=?").run(JSON.stringify([{
        evaluatorId: "00000000-0000-7000-8000-000000001305", source: { connectorType: "google",
          connectionId: "00000000-0000-7000-8000-000000001306", eventType: "sheets.spreadsheet_changed" }, when: { kind: "always" },
      }]));
      database.exec("UPDATE automation_directory SET evaluator_projection_json='[]' WHERE automation_id='00000000-0000-7000-8000-000000001303'");
      apply(database, 130, 129);
      const wakes = database.prepare(`SELECT substr(alarm_key,1,instr(alarm_key,':')-1) AS sidekick
        FROM _internal_durable_alarms WHERE kind='sidekick_delegation_sources'`).all();
      expect(wakes).toEqual([{ sidekick: "00000000-0000-7000-8000-000000001301" }]);
      expect(database.prepare("SELECT count(*) AS count FROM automation_directory").get()).toEqual({ count: 3 });
    } finally { database.close(); }
  });

  it("reconciles a workspace that already existed when the scheduler was deleted", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    const before = Date.now();
    // The order a deployed object actually sees: version 4 shipped in its own
    // release, so this object holds that release's identity row before the
    // bootstrap version exists at all.
    apply(database, SCHEDULE_ALARM_VERSION);
    seedIdentity(database);

    apply(database, BOOTSTRAP_VERSION, SCHEDULE_ALARM_VERSION);

    const entries = bootstrapEntries(database);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.alarm_key).toBe("workspace");
    // Immediate: the object it belongs to may have no other reason to wake.
    expect(entries[0]!.due_at).toBeGreaterThanOrEqual(before - 1_000);
    expect(entries[0]!.due_at).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  it("leaves a workspace created after the deletion nothing to reconcile", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");

    // A new object runs its whole ledger before it has an identity, so there is
    // nothing for a reconcile to find and no wake-up to pay for.
    apply(database, BOOTSTRAP_VERSION);

    expect(bootstrapEntries(database)).toEqual([]);
  });

  it("keeps the bootstrap out of the version that shipped without it", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, SCHEDULE_ALARM_VERSION - 1);
    seedIdentity(database);

    apply(database, SCHEDULE_ALARM_VERSION, SCHEDULE_ALARM_VERSION - 1);

    // Version 4 is released. Adding a statement to it changes the hash every
    // deployed object recorded and emits `workspace_do_schema_hash_mismatch:4`;
    // it still cannot make an old schema gain the new statement.
    expect(bootstrapEntries(database)).toEqual([]);
  });
});

describe("the WorkspaceDO context-suggestion retirement", () => {
  it("drops the feedback projection when version 25 applies", () => {
    const database = new DatabaseSync(":memory:");
    apply(database, 24);
    expect(database.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name = 'workspace_workstream_suggestion_feedback'`,
    ).get()).toEqual({ name: "workspace_workstream_suggestion_feedback" });

    apply(database, 25, 24);

    expect(database.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name = 'workspace_workstream_suggestion_feedback'`,
    ).get()).toBeUndefined();
  });
});

describe("the WorkspaceDO automation-ownership migration", () => {
  /** A directory row and its viewer overlay, as version 25 leaves them. */
  function seedProjectedAutomation(database: DatabaseSync): void {
    // The workspace-identity triggers refuse a row for another workspace, so
    // the object has to know which one it is before anything is written.
    seedIdentity(database);
    database.exec(`INSERT INTO automation_directory
      (automation_id, workspace_id, author_user_id, authority_generation, projection_version,
       payload_hash, lifecycle, scope, title, description, next_run_at, attention_code, projected_at)
     VALUES ('automation-1', '${WORKSPACE_ID}', 'user-1', 1, 1, 'sha256:one', 'active',
             'workspace', 'Weekly changelog', 'Posts the changelog.', NULL, NULL, 1)`);
    database.exec(`INSERT INTO workspace_workstream_directory
      (workstream_id, authority_generation, waterline, source_event_id, payload_hash, title,
       description, preview, scope, exact_state, last_activity_at, origin_type, title_status,
       latest_attention_ordinal, unread_tracking_start_ordinal,
       source_created_at, source_updated_at, projected_at)
     VALUES ('workstream-1', 1, 1, 'event-1', 'sha256:two', 'A run', '', '', 'personal',
             'idle', 1, 'automation', 'settled', 0, 0, 1, 1, 1)`);
  }

  it("carries every projected automation across the rebuild, owning nothing", () => {
    const database = new DatabaseSync(":memory:");
    apply(database, 25);
    seedProjectedAutomation(database);

    apply(database, 27, 25);

    // The rebuild is create-copy-drop-rename. What matters is that the rows
    // survive it and that the scratch name does not: a rebuild that left the
    // temporary table behind would pass a fresh-schema test and leave every
    // upgraded object with two directories.
    expect(database.prepare(
      `SELECT automation_id, scope, owning_workstream_id, title FROM automation_directory`,
    ).all()).toEqual([{
      automation_id: "automation-1",
      scope: "workspace",
      owning_workstream_id: null,
      title: "Weekly changelog",
    }]);
    expect(database.prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'automation_directory_v27'`,
    ).get()).toBeUndefined();
    // Recreated after the rename: the sidebar reads this table on every open,
    // and a rebuild that dropped its index would be a silent full scan.
    expect(database.prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'automation_directory'
         AND sql IS NOT NULL
        ORDER BY name`,
    ).all().map((row) => (row as { name: string }).name)).toEqual([
      "automation_directory_sidebar_idx",
      "automation_directory_workstream_idx",
    ]);
    // SQLite drops a table's triggers with the table. A rebuild that restored
    // only the indexes left every upgraded object without the one guard that
    // refuses a row from another workspace, while a fresh object kept it —
    // asserted here because the index assertion above passed throughout.
    expect(database.prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'automation_directory'
        ORDER BY name`,
    ).all().map((row) => (row as { name: string }).name)).toEqual([
      "automation_directory_workspace_identity_insert",
      "automation_directory_workspace_identity_update",
    ]);
  });

  it("admits a room's automation and refuses one that owns a room without saying so", () => {
    const database = new DatabaseSync(":memory:");
    apply(database, 27);
    // The rebuild recreates the workspace-identity guard, so a directory row
    // needs an identity to belong to.
    seedIdentity(database);

    database.exec(`INSERT INTO automation_directory
      (automation_id, workspace_id, author_user_id, authority_generation, projection_version,
       payload_hash, lifecycle, scope, owning_workstream_id, title, description,
       next_run_at, attention_code, projected_at)
     VALUES ('automation-2', '${WORKSPACE_ID}', 'user-1', 1, 1, 'sha256:three', 'active',
             'workstream', 'workstream-1', 'Monday agenda', 'Builds the agenda.', NULL, NULL, 1)`);

    // The scope names the room, so the two cannot disagree: a `workstream`
    // automation without one, or any other scope with one, is not a row this
    // table will hold.
    expect(() => database.exec(`INSERT INTO automation_directory
      (automation_id, workspace_id, author_user_id, authority_generation, projection_version,
       payload_hash, lifecycle, scope, owning_workstream_id, title, description,
       next_run_at, attention_code, projected_at)
     VALUES ('automation-3', '${WORKSPACE_ID}', 'user-1', 1, 1, 'sha256:four', 'active',
             'workstream', NULL, 'Nameless', '', NULL, NULL, 1)`)).toThrow();
    expect(() => database.exec(`INSERT INTO automation_directory
      (automation_id, workspace_id, author_user_id, authority_generation, projection_version,
       payload_hash, lifecycle, scope, owning_workstream_id, title, description,
       next_run_at, attention_code, projected_at)
     VALUES ('automation-4', '${WORKSPACE_ID}', 'user-1', 1, 1, 'sha256:five', 'active',
             'personal', 'workstream-1', 'Mine', '', NULL, NULL, 1)`)).toThrow();
  });

  it("starts every existing run's work stream hidden", () => {
    const database = new DatabaseSync(":memory:");
    apply(database, 25);
    seedProjectedAutomation(database);

    apply(database, 27, 25);

    // The column exists so a run can be *made* visible; nothing that already
    // ran becomes visible because the column arrived.
    expect(database.prepare(
      `SELECT automation_exposed FROM workspace_workstream_directory WHERE workstream_id = 'workstream-1'`,
    ).get()).toEqual({ automation_exposed: 0 });
  });
});

describe("the WorkspaceDO resource-version migration", () => {
  it("backfills history, increments semantic writes, and retains every R2 reference until deletion", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, RESOURCE_VERSIONING_VERSION - 1);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, resource_type, provider, title, mime_type, content_ref,
          metadata_json, last_hydrated_at, model_content_ref, model_content_status,
          created_at, updated_at)
       VALUES ('resource-1', ?, 'document', 'fixture', 'First', 'text/plain',
               'r2/original-1', '{"size":5}', '2026-08-27T01:00:00.000Z',
               'r2/model-1', 'ready', '2026-08-27T01:00:00.000Z', '2026-08-27T01:00:00.000Z')`,
    ).run(WORKSPACE_ID);

    apply(database, RESOURCE_VERSIONING_VERSION, RESOURCE_VERSIONING_VERSION - 1);
    expect(database.prepare(
      "SELECT current_version FROM resources WHERE id = 'resource-1'",
    ).get()).toEqual({ current_version: 1 });
    expect(database.prepare(
      "SELECT version, content_ref, model_content_ref FROM resource_versions WHERE resource_id = 'resource-1'",
    ).all()).toEqual([{ version: 1, content_ref: "r2/original-1", model_content_ref: "r2/model-1" }]);

    database.exec(
      `UPDATE resources
          SET title = 'Second', content_ref = 'r2/original-2', model_content_ref = NULL,
              model_content_status = 'pending', metadata_json = '{"size":6}',
              last_hydrated_at = '2026-08-27T02:00:00.000Z', updated_at = '2026-08-27T02:00:00.000Z'
        WHERE id = 'resource-1'`,
    );
    database.exec(
      `UPDATE resources
          SET model_content_ref = 'r2/model-2', model_content_status = 'ready',
              updated_at = '2026-08-27T02:01:00.000Z'
        WHERE id = 'resource-1'`,
    );
    expect(database.prepare(
      "SELECT current_version FROM resources WHERE id = 'resource-1'",
    ).get()).toEqual({ current_version: 2 });
    expect(database.prepare(
      `SELECT version, title, content_ref, model_content_ref
         FROM resource_versions WHERE resource_id = 'resource-1' ORDER BY version`,
    ).all()).toEqual([
      { version: 1, title: "First", content_ref: "r2/original-1", model_content_ref: "r2/model-1" },
      { version: 2, title: "Second", content_ref: "r2/original-2", model_content_ref: "r2/model-2" },
    ]);

    // A successful external refresh is a new observation even if it resolves
    // to the same bytes, so last_hydrated_at deliberately advances history.
    database.exec(
      `UPDATE resources
          SET last_hydrated_at = '2026-08-27T03:00:00.000Z',
              model_content_ref = 'r2/model-3', model_content_status = 'ready',
              updated_at = '2026-08-27T03:00:00.000Z'
        WHERE id = 'resource-1'`,
    );
    expect(database.prepare(
      "SELECT current_version FROM resources WHERE id = 'resource-1'",
    ).get()).toEqual({ current_version: 3 });
    expect(database.prepare(
      `SELECT version, model_content_ref
         FROM resource_versions WHERE resource_id = 'resource-1' ORDER BY version`,
    ).all()).toEqual([
      { version: 1, model_content_ref: "r2/model-1" },
      { version: 2, model_content_ref: "r2/model-2" },
      { version: 3, model_content_ref: "r2/model-3" },
    ]);

    database.exec("DELETE FROM resources WHERE id = 'resource-1'");
    expect(database.prepare(
      "SELECT object_ref FROM resource_object_deletion_outbox ORDER BY object_ref",
    ).all()).toEqual([
      { object_ref: "r2/model-1" },
      { object_ref: "r2/model-2" },
      { object_ref: "r2/model-3" },
      { object_ref: "r2/original-1" },
      { object_ref: "r2/original-2" },
    ]);
  });
});

describe("the WorkspaceDO resource-publication fence migration", () => {
  it("keeps existing cleanup rows eligible and permits an in-flight staged row", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, RESOURCE_PUBLICATION_FENCE_VERSION - 1);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resource_object_deletion_outbox
         (object_ref, workspace_id, resource_id, object_kind, created_at, updated_at)
       VALUES ('r2/existing', ?, 'resource-old', 'original', '2026-08-28', '2026-08-28')`,
    ).run(WORKSPACE_ID);

    apply(
      database,
      RESOURCE_PUBLICATION_FENCE_VERSION,
      RESOURCE_PUBLICATION_FENCE_VERSION - 1,
    );
    expect(database.prepare(
      "SELECT cleanup_eligible FROM resource_object_deletion_outbox WHERE object_ref = 'r2/existing'",
    ).get()).toEqual({ cleanup_eligible: 1 });

    database.prepare(
      `INSERT INTO resource_object_deletion_outbox
         (object_ref, workspace_id, resource_id, object_kind, cleanup_eligible, created_at, updated_at)
       VALUES ('r2/staged', ?, 'resource-new', 'original', 0, '2026-08-28', '2026-08-28')`,
    ).run(WORKSPACE_ID);
    expect(database.prepare(
      "SELECT cleanup_eligible FROM resource_object_deletion_outbox WHERE object_ref = 'r2/staged'",
    ).get()).toEqual({ cleanup_eligible: 0 });

    expect(() => database.prepare(
      `INSERT INTO resource_object_deletion_outbox
         (object_ref, workspace_id, resource_id, object_kind, cleanup_eligible, created_at, updated_at)
       VALUES ('r2/invalid', ?, 'resource-invalid', 'original', 2, '2026-08-28', '2026-08-28')`,
    ).run(WORKSPACE_ID)).toThrow(/CHECK constraint failed/u);

    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, resource_type, provider, title, mime_type, content_ref,
          metadata_json, attachment_status, created_at, updated_at)
       VALUES ('resource-new', ?, 'generated_file', 'avalon_generated', 'Staged',
               'text/plain', 'r2/staged', '{}', 'attached', '2026-08-28', '2026-08-28')`,
    ).run(WORKSPACE_ID);
    // A resource can be deleted before maintenance observes that its staged
    // pointer committed. The older enqueue trigger uses INSERT OR IGNORE, so
    // migration 21's promotion trigger must transfer the existing row to the
    // reaper instead of leaving it fenced forever.
    database.exec("DELETE FROM resources WHERE id = 'resource-new'");
    expect(database.prepare(
      "SELECT cleanup_eligible FROM resource_object_deletion_outbox WHERE object_ref = 'r2/staged'",
    ).get()).toEqual({ cleanup_eligible: 1 });
  });

  it("promotes staged ownership when pointers are replaced or history is deleted", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, RESOURCE_PUBLICATION_FENCE_VERSION);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, resource_type, provider, title, mime_type, content_ref,
          model_content_ref, metadata_json, attachment_status, created_at, updated_at)
       VALUES ('resource-replaced', ?, 'generated_file', 'avalon_generated', 'Replaced',
               'text/plain', 'r2/original-old', 'r2/model-old', '{}', 'attached',
               '2026-08-28', '2026-08-28')`,
    ).run(WORKSPACE_ID);
    const stage = database.prepare(
      `INSERT INTO resource_object_deletion_outbox
         (object_ref, workspace_id, resource_id, object_kind, cleanup_eligible, created_at, updated_at)
       VALUES (?, ?, 'resource-replaced', ?, 0, '2026-08-28', '2026-08-28')`,
    );
    stage.run("r2/original-old", WORKSPACE_ID, "original");
    stage.run("r2/model-old", WORKSPACE_ID, "derivative");

    database.exec(
      `UPDATE resources
          SET content_ref = 'r2/original-new', model_content_ref = 'r2/model-new',
              updated_at = '2026-08-29'
        WHERE id = 'resource-replaced'`,
    );
    expect(database.prepare(
      `SELECT object_ref, cleanup_eligible FROM resource_object_deletion_outbox
        WHERE object_ref IN ('r2/original-old', 'r2/model-old') ORDER BY object_ref`,
    ).all()).toEqual([
      { object_ref: "r2/model-old", cleanup_eligible: 1 },
      { object_ref: "r2/original-old", cleanup_eligible: 1 },
    ]);

    database.prepare(
      `INSERT INTO resource_object_deletion_outbox
         (object_ref, workspace_id, resource_id, object_kind, cleanup_eligible, created_at, updated_at)
       VALUES ('r2/history-only', ?, 'resource-replaced', 'original', 0,
               '2026-08-28', '2026-08-28')`,
    ).run(WORKSPACE_ID);
    database.exec(
      `UPDATE resource_versions SET content_ref = 'r2/history-only'
        WHERE resource_id = 'resource-replaced' AND version = 1`,
    );
    database.exec(
      "DELETE FROM resource_versions WHERE resource_id = 'resource-replaced' AND version = 1",
    );
    expect(database.prepare(
      `SELECT cleanup_eligible FROM resource_object_deletion_outbox
        WHERE object_ref = 'r2/history-only'`,
    ).get()).toEqual({ cleanup_eligible: 1 });
    database.close();
  });
});

describe("the WorkspaceDO version-provenance migration", () => {
  it("leaves pre-provenance history unattributed and attributes every capture after it", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, VERSION_PROVENANCE_VERSION - 1);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, resource_type, provider, title, mime_type, content_ref,
          metadata_json, created_at, updated_at)
       VALUES ('resource-1', ?, 'generated_file', 'avalon_generated', 'Draft', 'text/markdown',
               'r2/original-1', '{}', '2026-08-28T01:00:00.000Z', '2026-08-28T01:00:00.000Z')`,
    ).run(WORKSPACE_ID);
    database.exec(
      `UPDATE resources SET content_ref = 'r2/original-2', updated_at = '2026-08-28T02:00:00.000Z'
        WHERE id = 'resource-1'`,
    );

    apply(database, VERSION_PROVENANCE_VERSION, VERSION_PROVENANCE_VERSION - 1);
    // History captured before provenance existed says so rather than claiming
    // an author the migration would have to invent. Its objects are ordinary
    // bucket objects, which the migration does know.
    expect(database.prepare(
      `SELECT version, author_kind, author_run_id, cause, storage_kind
         FROM resource_versions WHERE resource_id = 'resource-1' ORDER BY version`,
    ).all()).toEqual([
      { version: 1, author_kind: null, author_run_id: null, cause: null, storage_kind: "object" },
      { version: 2, author_kind: null, author_run_id: null, cause: null, storage_kind: "object" },
    ]);

    database.exec(
      `UPDATE resources
          SET content_ref = 'r2/original-3', updated_at = '2026-08-28T03:00:00.000Z',
              revision_author_kind = 'agent', revision_author_run_id = 'run-7',
              revision_cause = 'published'
        WHERE id = 'resource-1'`,
    );
    expect(database.prepare(
      `SELECT version, author_kind, author_run_id, author_user_id, author_connection_id,
              cause, storage_kind
         FROM resource_versions WHERE resource_id = 'resource-1' AND version = 3`,
    ).get()).toEqual({
      version: 3,
      author_kind: "agent",
      author_run_id: "run-7",
      author_user_id: null,
      author_connection_id: null,
      cause: "published",
      storage_kind: "object",
    });

    // The seam is staged, not assumed: a producer whose refs are a different
    // shape says so on the swap, and capture records what it said rather than
    // the only value that exists today.
    database.exec(
      `UPDATE resources
          SET content_ref = 'editor/snapshot-1', updated_at = '2026-08-28T04:00:00.000Z',
              revision_storage_kind = 'editor_snapshot'
        WHERE id = 'resource-1'`,
    );
    expect(database.prepare(
      "SELECT storage_kind FROM resource_versions WHERE resource_id = 'resource-1' AND version = 4",
    ).get()).toEqual({ storage_kind: "editor_snapshot" });
    // And it is released with the rest, so the next capture is an object again
    // rather than inheriting a shape nobody claimed.
    database.exec(
      `UPDATE resources SET content_ref = 'r2/original-5',
              updated_at = '2026-08-28T05:00:00.000Z' WHERE id = 'resource-1'`,
    );
    expect(database.prepare(
      "SELECT storage_kind FROM resource_versions WHERE resource_id = 'resource-1' AND version = 5",
    ).get()).toEqual({ storage_kind: "object" });
  });

  it("attributes a resource's first version from the row that created it", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, VERSION_PROVENANCE_VERSION);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, connection_id, resource_type, provider, title, content_ref,
          metadata_json, created_at, updated_at,
          revision_author_kind, revision_author_connection_id, revision_cause)
       VALUES ('resource-2', ?, 'connection-1', 'document', 'notion', 'Spec', 'r2/original-1',
               '{}', '2026-08-28T01:00:00.000Z', '2026-08-28T01:00:00.000Z',
               'connector', 'connection-1', 'created')`,
    ).run(WORKSPACE_ID);
    expect(database.prepare(
      `SELECT version, author_kind, author_connection_id, cause
         FROM resource_versions WHERE resource_id = 'resource-2'`,
    ).all()).toEqual([
      { version: 1, author_kind: "connector", author_connection_id: "connection-1", cause: "created" },
    ]);
  });

  it("attributes only the swap that staged an author, never the writes after it", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, VERSION_PROVENANCE_VERSION);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, connection_id, resource_type, provider, title, content_ref,
          metadata_json, created_at, updated_at,
          revision_author_kind, revision_author_connection_id, revision_cause)
       VALUES ('resource-4', ?, 'connection-1', 'document', 'notion', 'Spec', 'r2/original-1',
               '{}', '2026-08-28T01:00:00.000Z', '2026-08-28T01:00:00.000Z',
               'connector', 'connection-1', 'created')`,
    ).run(WORKSPACE_ID);

    // A writer that stages nothing: the derivative service healing a hash, a
    // provider webhook renaming a page, the origin backfill. Each of these
    // captures a version, and none of them knows an author.
    database.exec(
      `UPDATE resources SET canonical_url = 'https://notion.test/spec',
              updated_at = '2026-08-28T02:00:00.000Z'
        WHERE id = 'resource-4'`,
    );

    expect(database.prepare(
      `SELECT version, author_kind, author_connection_id, cause
         FROM resource_versions WHERE resource_id = 'resource-4' ORDER BY version`,
    ).all()).toEqual([
      { version: 1, author_kind: "connector", author_connection_id: "connection-1", cause: "created" },
      // Not the connector, and not "created": nothing recorded who did this,
      // and saying so is the whole point of recording provenance at all.
      { version: 2, author_kind: null, author_connection_id: null, cause: null },
    ]);
    // The row itself stops claiming an author once its capture has read one.
    expect(database.prepare(
      "SELECT revision_author_kind, revision_cause FROM resources WHERE id = 'resource-4'",
    ).get()).toEqual({ revision_author_kind: null, revision_cause: null });
  });

  it("refuses a capture whose author identity does not match its kind", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, VERSION_PROVENANCE_VERSION);
    seedIdentity(database);
    const insert = (kind: string, column: string, value: string): void => {
      database.prepare(
        `INSERT INTO resources
           (id, workspace_id, resource_type, provider, title, metadata_json,
            created_at, updated_at, revision_author_kind, ${column}, revision_cause)
         VALUES ('resource-3', ?, 'document', 'notion', 'Spec', '{}',
                 '2026-08-28T01:00:00.000Z', '2026-08-28T01:00:00.000Z', ?, ?, 'created')`,
      ).run(WORKSPACE_ID, kind, value);
    };
    // An agent author identified by a user, a connector author identified by a
    // run: each names an identity its kind cannot have, and attribution the
    // rail would render as fact is not somewhere to discover that later.
    expect(() => insert("agent", "revision_author_user_id", "user-1"))
      .toThrow(/resource_version_provenance_mismatch/u);
    expect(() => insert("connector", "revision_author_run_id", "run-1"))
      .toThrow(/resource_version_provenance_mismatch/u);
    expect(() => insert("system", "revision_author_user_id", "user-1"))
      .toThrow(/resource_version_provenance_mismatch/u);
  });
});

describe("the WorkspaceDO resource-slug migration", () => {
  it("holds one slug per resource without making an alias a new version", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, RESOURCE_SLUG_VERSION - 1);
    seedIdentity(database);
    const insert = database.prepare(
      `INSERT INTO resources
         (id, workspace_id, resource_type, provider, title, content_ref, metadata_json,
          created_at, updated_at)
       VALUES (?, ?, 'document', 'notion', 'Spec', 'r2/original-1', '{}',
               '2026-08-28T01:00:00.000Z', '2026-08-28T01:00:00.000Z')`,
    );
    insert.run("resource-1", WORKSPACE_ID);
    insert.run("resource-2", WORKSPACE_ID);

    apply(database, RESOURCE_SLUG_VERSION, RESOURCE_SLUG_VERSION - 1);
    // Rows that predate the alias have none; nothing in SQL can mint one,
    // so the column says so and a bounded pass fills them in.
    expect(database.prepare("SELECT id, slug FROM resources ORDER BY id").all()).toEqual([
      { id: "resource-1", slug: null },
      { id: "resource-2", slug: null },
    ]);

    database.exec("UPDATE resources SET slug = 'amber-crisp-lucid-lantern' WHERE id = 'resource-1'");
    // Two resources without an alias are not two resources with the same one:
    // the partial index leaves the nulls alone and still refuses a duplicate.
    expect(() => database.exec(
      "UPDATE resources SET slug = 'amber-crisp-lucid-lantern' WHERE id = 'resource-2'",
    )).toThrow(/UNIQUE constraint failed/u);

    // Naming a resource is not a new state of its content, so allocating one
    // must not push a version into the history the rail lists.
    expect(database.prepare(
      "SELECT current_version FROM resources WHERE id = 'resource-1'",
    ).get()).toEqual({ current_version: 1 });
    expect(database.prepare(
      "SELECT COUNT(*) AS count FROM resource_versions WHERE resource_id = 'resource-1'",
    ).get()).toEqual({ count: 1 });
  });
});

describe("the WorkspaceDO pending attachment reservation migration", () => {
  it("makes a pending reservation a database-level deletion fence", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, DRAFT_RESERVATION_VERSION);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, resource_type, provider, title, metadata_json,
          uploaded_by_user_id, attachment_status, created_at, updated_at)
       VALUES (?, ?, 'document', 'avalon_upload', 'Pending', '{}', ?, 'draft', ?, ?)`,
    ).run(
      "00000000-0000-7000-8000-0000000000b1",
      WORKSPACE_ID,
      "00000000-0000-7000-8000-0000000000b2",
      "2026-08-28T00:00:00.000Z",
      "2026-08-28T00:00:00.000Z",
    );
    database.prepare(
      `INSERT INTO pending_attachment_reservations
         (workspace_id, workstream_id, input_id, resource_id, user_id, created_at)
       VALUES (?, ?, ?, ?, ?, 1)`,
    ).run(
      WORKSPACE_ID,
      "00000000-0000-7000-8000-0000000000b3",
      "00000000-0000-7000-8000-0000000000b4",
      "00000000-0000-7000-8000-0000000000b1",
      "00000000-0000-7000-8000-0000000000b2",
    );

    expect(() => database.exec(
      "DELETE FROM resources WHERE id = '00000000-0000-7000-8000-0000000000b1'",
    )).toThrow();
    expect(database.prepare(
      `SELECT id FROM resources
        WHERE attachment_status = 'draft'
          AND NOT EXISTS (
            SELECT 1 FROM pending_attachment_reservations reservation
             WHERE reservation.resource_id = resources.id
          )`,
    ).all()).toEqual([]);

    database.exec(
      "DELETE FROM pending_attachment_reservations WHERE input_id = '00000000-0000-7000-8000-0000000000b4'",
    );
    database.exec("DELETE FROM resources WHERE id = '00000000-0000-7000-8000-0000000000b1'");
    expect(database.prepare("SELECT COUNT(*) AS count FROM resources").get()).toEqual({ count: 0 });
    database.close();
  });
});

describe("the WorkspaceDO memory-embedding migration", () => {
  it("requeues only current active memories and wakes an existing workspace", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, OPENROUTER_MEMORY_EMBEDDING_VERSION - 1);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO memory_scopes
         (memory_scope_id, workspace_id, kind, owner_id, created_at)
       VALUES ('scope-1', ?, 'workspace', ?, '2026-08-27T00:00:00.000Z')`,
    ).run(WORKSPACE_ID, WORKSPACE_ID);
    database.exec(
      `INSERT INTO memory_items
         (memory_item_id, memory_scope_id, workspace_id, text, revision, expires_at,
          provenance_json, invalidated_at, invalidated_by_principal_json,
          invalidation_reason, last_mutation_id, created_at, updated_at)
       VALUES
         ('active', 'scope-1', '${WORKSPACE_ID}', 'active memory', 2, NULL,
          '{}', NULL, NULL, NULL, 'mutation-active', '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:00.000Z'),
         ('invalidated', 'scope-1', '${WORKSPACE_ID}', 'invalidated memory', 1, NULL,
          '{}', '2026-08-27T00:00:00.000Z', '{}', 'retired', 'mutation-invalid',
          '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:00.000Z'),
         ('expired', 'scope-1', '${WORKSPACE_ID}', 'expired memory', 1, '2020-01-01T00:00:00.000Z',
          '{}', NULL, NULL, NULL, 'mutation-expired', '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:00.000Z')`,
    );
    database.exec(
      `INSERT INTO memory_index_outbox
         (outbox_id, memory_item_id, memory_scope_id, workspace_id, revision,
          operation, status, attempt_count, available_at, completed_at, created_at, updated_at)
       VALUES
         ('outbox-active', 'active', 'scope-1', '${WORKSPACE_ID}', 2, 'upsert',
          'completed', 3, '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:01.000Z',
          '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:01.000Z'),
         ('outbox-invalid', 'invalidated', 'scope-1', '${WORKSPACE_ID}', 1, 'upsert',
          'completed', 1, '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:01.000Z',
          '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:01.000Z'),
         ('outbox-expired', 'expired', 'scope-1', '${WORKSPACE_ID}', 1, 'upsert',
          'completed', 1, '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:01.000Z',
          '2026-08-27T00:00:00.000Z', '2026-08-27T00:00:01.000Z')`,
    );

    apply(database, OPENROUTER_MEMORY_EMBEDDING_VERSION, OPENROUTER_MEMORY_EMBEDDING_VERSION - 1);

    expect(database.prepare(
      `SELECT memory_item_id, status, attempt_count, completed_at
         FROM memory_index_outbox ORDER BY memory_item_id`,
    ).all()).toEqual([
      { memory_item_id: "active", status: "pending", attempt_count: 0, completed_at: null },
      { memory_item_id: "expired", status: "completed", attempt_count: 1, completed_at: "2026-08-27T00:00:01.000Z" },
      { memory_item_id: "invalidated", status: "completed", attempt_count: 1, completed_at: "2026-08-27T00:00:01.000Z" },
    ]);
    expect(bootstrapEntries(database)).toHaveLength(1);
  });
});

describe("the WorkspaceDO artifact-hostname migration", () => {
  it("keeps old artifacts nullable, then freezes a valid four-word stub", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, ARTIFACT_REGISTRY_VERSION);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO resources
         (id, workspace_id, resource_type, provider, title, metadata_json, created_at, updated_at)
       VALUES ('resource-1', ?, 'generated_site', 'avalon_generated', 'Site', '{}',
               '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')`,
    ).run(WORKSPACE_ID);
    database.prepare(
      `INSERT INTO artifact_registry
         (artifact_id, workspace_id, workstream_id, resource_id, mode, stateful,
          current_version, manifest_ref, created_at, updated_at)
       VALUES ('artifact-1', ?, 'workstream-1', 'resource-1', 'static', 0,
               1, 'artifact/artifact-1/v1/manifest.json', 1, 1)`,
    ).run(WORKSPACE_ID);

    apply(database, ARTIFACT_HOSTNAME_VERSION, ARTIFACT_REGISTRY_VERSION);
    expect(database.prepare(
      "SELECT hostname_stub FROM artifact_registry WHERE artifact_id = 'artifact-1'",
    ).get()).toEqual({ hostname_stub: null });

    database.exec(
      "UPDATE artifact_registry SET hostname_stub = 'level-luminous-sequential-schrodinger' WHERE artifact_id = 'artifact-1'",
    );
    expect(() => database.exec(
      "UPDATE artifact_registry SET hostname_stub = 'another-readable-origin-stub' WHERE artifact_id = 'artifact-1'",
    )).toThrow(/immutable/iu);
    // SQLite's `IS NOT` is deliberately null-safe: unlike `!=`, this also
    // rejects clearing a value that has already become the public origin.
    expect(() => database.exec(
      "UPDATE artifact_registry SET hostname_stub = NULL WHERE artifact_id = 'artifact-1'",
    )).toThrow(/immutable/iu);
    expect(() => database.exec(
      "INSERT INTO artifact_registry (artifact_id, workspace_id, workstream_id, resource_id, mode, stateful, current_version, manifest_ref, hostname_stub, created_at, updated_at) VALUES ('artifact-2', 'wrong', 'workstream-2', 'resource-1', 'static', 0, 1, 'x', 'only-three-words', 1, 1)",
    )).toThrow();
    database.close();
  });
});

describe("the WorkspaceDO random artifact-hostname migration", () => {
  it("admits a random alphanumeric stub beside a four-word one and refuses other shapes", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, RANDOM_ARTIFACT_HOSTNAME_VERSION - 1);
    seedIdentity(database);
    // One resource per artifact: `artifact_registry.resource_id` is unique.
    const register = (artifactId: string, stub: string | null): void => {
      database.prepare(
        `INSERT OR IGNORE INTO resources
           (id, workspace_id, resource_type, provider, title, metadata_json, created_at, updated_at)
         VALUES (?, ?, 'generated_site', 'avalon_generated', 'Site', '{}',
                 '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')`,
      ).run(artifactId, WORKSPACE_ID);
      database.prepare(
        `INSERT INTO artifact_registry
           (artifact_id, workspace_id, workstream_id, resource_id, mode, stateful,
            current_version, manifest_ref, hostname_stub, created_at, updated_at)
         VALUES (?, ?, 'workstream-1', ?, 'static', 0, 1, 'x', ?, 1, 1)`,
      ).run(artifactId, WORKSPACE_ID, artifactId, stub);
    };
    register("artifact-old", "level-luminous-sequential-schrodinger");
    expect(() => register("artifact-new", "k3x9q2mz")).toThrow(/artifact_hostname_stub_invalid/u);

    apply(database, RANDOM_ARTIFACT_HOSTNAME_VERSION, RANDOM_ARTIFACT_HOSTNAME_VERSION - 1);

    register("artifact-new", "k3x9q2mz");
    register("artifact-longer", "k3x9q2mz7w");
    expect(database.prepare(
      "SELECT artifact_id, hostname_stub FROM artifact_registry ORDER BY artifact_id",
    ).all()).toEqual([
      { artifact_id: "artifact-longer", hostname_stub: "k3x9q2mz7w" },
      { artifact_id: "artifact-new", hostname_stub: "k3x9q2mz" },
      { artifact_id: "artifact-old", hostname_stub: "level-luminous-sequential-schrodinger" },
    ]);
    for (const invalid of ["k3x9q2m", "K3X9Q2MZ", "k3x9-q2m", "only-three-words"]) {
      expect(() => register(`artifact-${invalid}`, invalid)).toThrow(/artifact_hostname_stub_invalid/u);
    }
    register("artifact-late", null);
    expect(() => database.exec("UPDATE artifact_registry SET hostname_stub = 'Q2MZK3X9' WHERE artifact_id = 'artifact-late'"))
      .toThrow(/artifact_hostname_stub_invalid/u);
    database.exec("UPDATE artifact_registry SET hostname_stub = 'q2mzk3x9' WHERE artifact_id = 'artifact-late'");
    database.close();
  });
});

describe("the WorkspaceDO ranking-request parking column", () => {
  it("adds `pending_due_at` to a set that already exists, unset", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, RANKING_PENDING_DUE_VERSION - 1);
    database.prepare(
      `INSERT INTO suggested_work_sets (
        user_id, candidate_fingerprint, opportunity_ids_json, ranking_reasoning,
        model, status, due_at, request_seq, lease_id, lease_expires_at,
        last_ranked_at, created_at, updated_at
      ) VALUES (?, 'f', '[]', '', NULL, 'stale', 100, 3, NULL, NULL, NULL, 0, 0)`,
    ).run("00000000-0000-7000-8000-0000000000b1");

    apply(database, RANKING_PENDING_DUE_VERSION, RANKING_PENDING_DUE_VERSION - 1);

    // A deployed object upgrades with its rows and their scheduling state
    // intact; the new column is only ever written while a pass holds a lease.
    expect(database.prepare(
      `SELECT user_id, due_at, request_seq, pending_due_at FROM suggested_work_sets`,
    ).all()).toEqual([{
      user_id: "00000000-0000-7000-8000-0000000000b1",
      due_at: 100,
      request_seq: 3,
      pending_due_at: null,
    }]);
  });
});

describe("the WorkspaceDO hosted-Sidekick migration", () => {
  const HOSTED_SIDEKICK_VERSION = 91;

  it("keeps every directory row and enrols each one for import", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, HOSTED_SIDEKICK_VERSION - 1);
    seedIdentity(database);
    const insert = database.prepare(
      `INSERT INTO automation_directory
         (automation_id, workspace_id, author_user_id, source_version, payload_hash, lifecycle, scope,
          owning_workstream_id, title, description, next_run_at, projected_at)
       VALUES (?, ?, ?, 3, 'h', ?, ?, ?, ?, '', ?, 7)`,
    );
    insert.run("00000000-0000-7000-8000-0000000000c1", WORKSPACE_ID, "00000000-0000-7000-8000-0000000000c3",
      "active", "workspace", null, "Morning briefing", 1_000);
    insert.run("00000000-0000-7000-8000-0000000000c2", WORKSPACE_ID, "00000000-0000-7000-8000-0000000000c3",
      "paused", "workstream", "00000000-0000-7000-8000-0000000000c4", "Call prep", null);

    apply(database, HOSTED_SIDEKICK_VERSION, HOSTED_SIDEKICK_VERSION - 1);

    // What the legacy object published survives as it was; the definition
    // columns stay empty until the import writes them, and `region` unset is
    // what lets a late legacy copy still land.
    expect(database.prepare(
      `SELECT automation_id, lifecycle, scope, owning_workstream_id, title, next_run_at, source_version,
              region, paused_by, accepted_definition_revision, authority_generation
         FROM automation_directory ORDER BY automation_id`,
    ).all()).toEqual([
      { automation_id: "00000000-0000-7000-8000-0000000000c1", lifecycle: "active", scope: "workspace",
        owning_workstream_id: null, title: "Morning briefing", next_run_at: 1_000, source_version: 3,
        region: null, paused_by: null, accepted_definition_revision: null, authority_generation: null },
      { automation_id: "00000000-0000-7000-8000-0000000000c2", lifecycle: "paused", scope: "workstream",
        owning_workstream_id: "00000000-0000-7000-8000-0000000000c4", title: "Call prep", next_run_at: null,
        source_version: 3, region: null, paused_by: null, accepted_definition_revision: null,
        authority_generation: null },
    ]);
    expect(database.prepare(
      `SELECT sidekick_id, state, attempts, not_before, imported_at FROM sidekick_imports ORDER BY sidekick_id`,
    ).all()).toEqual([
      { sidekick_id: "00000000-0000-7000-8000-0000000000c1", state: "pending", attempts: 0, not_before: 0, imported_at: null },
      { sidekick_id: "00000000-0000-7000-8000-0000000000c2", state: "pending", attempts: 0, not_before: 0, imported_at: null },
    ]);
    // The tables a hosted Sidekick writes exist, empty.
    for (const table of ["sidekick_revisions", "sidekick_schedules", "sidekick_runs", "sidekick_children"]) {
      expect(database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).toEqual({ count: 0 });
    }
  });

  it("drops the import ledger once the legacy class is gone, and keeps every Sidekick", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, HOSTED_SIDEKICK_VERSION);
    seedIdentity(database);
    database.prepare(
      `INSERT INTO automation_directory
         (automation_id, workspace_id, author_user_id, source_version, payload_hash, lifecycle, scope,
          owning_workstream_id, title, description, next_run_at, projected_at, region)
       VALUES (?, ?, ?, 3, 'h', 'active', 'workspace', NULL, 'Morning briefing', '', NULL, 7, 'global')`,
    ).run("00000000-0000-7000-8000-0000000000c1", WORKSPACE_ID, "00000000-0000-7000-8000-0000000000c3");
    database.prepare(`INSERT INTO sidekick_imports (sidekick_id, state) VALUES (?, 'imported')`)
      .run("00000000-0000-7000-8000-0000000000c1");

    apply(database, HOSTED_SIDEKICK_VERSION + 1, HOSTED_SIDEKICK_VERSION);

    expect(database.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'sidekick_imports%'`).all()).toEqual([]);
    expect(database.prepare(`SELECT automation_id, title, region FROM automation_directory`).all()).toEqual([
      { automation_id: "00000000-0000-7000-8000-0000000000c1", title: "Morning briefing", region: "global" },
    ]);
  });

  it("keeps a Thread-owned Sidekick's audience: Organization-wide owners stay Organization, personal ones share with their viewers", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    apply(database, SIDEKICK_SCOPE_RETIREMENT_VERSION - 1);
    seedIdentity(database);
    const author = "00000000-0000-7000-8000-0000000000c3";
    const viewer = "00000000-0000-7000-8000-0000000000e1";
    const breakoutViewer = "00000000-0000-7000-8000-0000000000e2";
    const openThread = "00000000-0000-7000-8000-0000000000d1";
    const privateThread = "00000000-0000-7000-8000-0000000000d3";
    const insertThread = database.prepare(`INSERT INTO channels (
        workstream_id, authority_generation, waterline, source_event_id, payload_hash, title, description, preview, scope,
        exact_state, origin_type, title_status, latest_attention_ordinal, unread_tracking_start_ordinal, last_activity_at,
        source_created_at, source_updated_at, projected_at)
      VALUES (?, 1, 1, ?, 'hash', 'Thread', '', '', ?, 'idle', 'ad_hoc', 'settled', 0, 0, 1, 1, 1, 1)`);
    insertThread.run(openThread, "event-open", "workspace");
    insertThread.run(privateThread, "event-private", "personal");
    const insertViewer = database.prepare(`INSERT INTO channel_viewers (
        workstream_id, user_id, authority_generation, waterline, source_event_id, payload_hash, is_participant, unread_count,
        you_are_mentioned, listable, seen_attention_ordinal, manual_unread_generation, latest_mention_attention_ordinal,
        projected_at, participant_added_at)
      VALUES (?, ?, 1, 1, ?, 'hash', 1, 0, 0, 1, 0, 0, 0, 30, ?)`);
    insertViewer.run(privateThread, author, "viewer-author", 20);
    insertViewer.run(privateThread, viewer, "viewer-one", 25);
    insertViewer.run(openThread, viewer, "viewer-open", 25);
    database.prepare(`INSERT INTO breakouts (
        workstream_id, substream_id, authority_generation, waterline, source_event_id, payload_hash, title, description, scope,
        exact_state, title_status, last_activity_at, latest_attention_ordinal, unread_tracking_start_ordinal,
        source_created_at, source_updated_at, projected_at)
      VALUES (?, ?, 1, 1, 'breakout-event', 'hash', 'Breakout', '', 'personal', 'idle', 'settled', 1, 0, 0, 1, 1, 1)`)
      .run(openThread, "00000000-0000-7000-8000-0000000000d2");
    database.prepare(`INSERT INTO breakout_viewers (
        workstream_id, substream_id, user_id, authority_generation, waterline, source_event_id, payload_hash, is_participant,
        unread_count, you_are_mentioned, unseen, listable, seen_attention_ordinal, manual_unread_generation,
        latest_mention_attention_ordinal, projected_at)
      VALUES (?, ?, ?, 1, 1, 'breakout-viewer', 'hash', 1, 0, 0, 0, 1, 0, 0, 0, 40)`)
      .run(openThread, "00000000-0000-7000-8000-0000000000d2", breakoutViewer);
    const insert = database.prepare(
      `INSERT INTO automation_directory
         (automation_id, workspace_id, author_user_id, source_version, payload_hash, lifecycle, paused_by, scope,
          owning_workstream_id, owning_substream_id, owning_room_archived_at, title, description, next_run_at,
          projected_at, region)
       VALUES (?, ?, ?, 1, 'h', ?, ?, ?, ?, ?, ?, ?, '', NULL, 1, 'global')`,
    );
    insert.run("00000000-0000-7000-8000-0000000000c1", WORKSPACE_ID, author, "active", null, "workstream",
      openThread, "0", null, "Open Thread helper");
    insert.run("00000000-0000-7000-8000-0000000000c2", WORKSPACE_ID, author, "paused", "room_archive", "workstream",
      openThread, "0", 5, "Archived with its room");
    insert.run("00000000-0000-7000-8000-0000000000c4", WORKSPACE_ID, author, "active", null, "personal",
      null, "0", null, "Mine");
    insert.run("00000000-0000-7000-8000-0000000000c5", WORKSPACE_ID, author, "active", null, "workstream",
      privateThread, "0", null, "Private Thread helper");
    insert.run("00000000-0000-7000-8000-0000000000c6", WORKSPACE_ID, author, "active", null, "workstream",
      openThread, "00000000-0000-7000-8000-0000000000d2", null, "Private Breakout helper");
    insert.run("00000000-0000-7000-8000-0000000000c7", WORKSPACE_ID, author, "active", null, "workstream",
      "00000000-0000-7000-8000-0000000000d9", "0", null, "Owner gone");

    apply(database, SIDEKICK_SCOPE_RETIREMENT_VERSION, SIDEKICK_SCOPE_RETIREMENT_VERSION - 1);

    expect(database.prepare(
      `SELECT title, lifecycle, paused_by, scope, owning_workstream_id, owning_substream_id
         FROM automation_directory ORDER BY automation_id`,
    ).all()).toEqual([
      { title: "Open Thread helper", lifecycle: "active", paused_by: null, scope: "workspace", owning_workstream_id: null, owning_substream_id: "0" },
      { title: "Archived with its room", lifecycle: "deleted", paused_by: null, scope: "workspace", owning_workstream_id: null, owning_substream_id: "0" },
      { title: "Mine", lifecycle: "active", paused_by: null, scope: "personal", owning_workstream_id: null, owning_substream_id: "0" },
      { title: "Private Thread helper", lifecycle: "active", paused_by: null, scope: "personal", owning_workstream_id: null, owning_substream_id: "0" },
      { title: "Private Breakout helper", lifecycle: "active", paused_by: null, scope: "personal", owning_workstream_id: null, owning_substream_id: "0" },
      { title: "Owner gone", lifecycle: "active", paused_by: null, scope: "personal", owning_workstream_id: null, owning_substream_id: "0" },
    ]);
    // The private owners' viewers, never the author, and nobody for an
    // Organization-wide owner or one that is gone.
    expect(database.prepare(`SELECT sidekick_id, user_id, added_at FROM sidekick_audience ORDER BY sidekick_id, user_id`).all()).toEqual([
      { sidekick_id: "00000000-0000-7000-8000-0000000000c5", user_id: viewer, added_at: 25 },
      { sidekick_id: "00000000-0000-7000-8000-0000000000c6", user_id: breakoutViewer, added_at: 40 },
    ]);
    expect(database.prepare(`SELECT name FROM sqlite_master WHERE name = 'channel_rail_sidekick_owner_update'`).all()).toEqual([]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});

describe("the WorkspaceDO migration ledger", () => {
  // Version 140 is the last one main shipped (2026-11-09, efb0cb70a, #1490);
  // every Organization object already holds a receipt for each of these, so
  // none may change. Versions above it are unshipped until this branch deploys.
  it("keeps every shipped migration fingerprint through v140 immutable", () => {
    expect(WORKSPACE_DO_SCHEMA_MIGRATIONS
      .filter((migration) => migration.version <= 140)
      .map((migration) => [migration.version, durableObjectMigrationHash(migration)]))
      .toEqual([
        [1, "fnv1a64:e9ab4e8aef8cdca6"], [2, "fnv1a64:3e3fba9e408f99fe"], [3, "fnv1a64:afd5eb5841d15b82"],
        [4, "fnv1a64:b1421579c08beaf8"], [5, "fnv1a64:cdd31f98c145d214"], [6, "fnv1a64:533604cf17839cf3"],
        [7, "fnv1a64:570239e3f5dc34e0"], [8, "fnv1a64:d8ada5b6fbd6a4a5"], [9, "fnv1a64:3efd758d55b196d8"],
        [10, "fnv1a64:201c6dea45a32971"], [11, "fnv1a64:fcec86cf3bc315e7"], [12, "fnv1a64:aa12afdf6dbbca18"],
        [13, "fnv1a64:f7f2e2eb01244f9a"], [14, "fnv1a64:e503628c45b96839"], [15, "fnv1a64:e2849eef96d4d530"],
        [16, "fnv1a64:689c6e3383049c8a"], [17, "fnv1a64:a5e3d3830bce6927"], [18, "fnv1a64:4995d6a315e97c58"],
        [19, "fnv1a64:71c58b6c187bf832"], [20, "fnv1a64:02e80259edb639a7"], [21, "fnv1a64:fc29f22b926039ea"],
        [22, "fnv1a64:243de4c435234765"], [23, "fnv1a64:67a13012beb19e9c"], [24, "fnv1a64:ec0656a31aafc687"],
        [25, "fnv1a64:8c49cd26e656dbcf"], [26, "fnv1a64:247ef722b92c6204"], [27, "fnv1a64:f00e440851a58b13"],
        [28, "fnv1a64:b5da9a0c5912e2a1"], [29, "fnv1a64:8fa1c5289f934b6c"], [30, "fnv1a64:979fe51baed2fdbe"],
        [31, "fnv1a64:4e623c3a9e042063"], [32, "fnv1a64:8869484c34f051be"], [33, "fnv1a64:4468d9f88ccef101"],
        [34, "fnv1a64:7cccec88150563d1"], [35, "fnv1a64:a1fff72bf7df0d61"], [36, "fnv1a64:f1fd1404a0419094"],
        [37, "fnv1a64:65d7e43da0730488"], [38, "fnv1a64:c54a24ba7ec9ede0"], [39, "fnv1a64:2be47a8be58b6e2d"],
        [40, "fnv1a64:9e746597720c0a5e"], [41, "fnv1a64:3563684105b4e07d"], [42, "fnv1a64:2d01e881a48e89ba"],
        [43, "fnv1a64:a43109cf34ba76db"], [44, "fnv1a64:2d789daea84f6be5"], [45, "fnv1a64:684e9751df84008b"],
        [46, "fnv1a64:2ff789898af1db34"], [47, "fnv1a64:bc12c517b36a44cd"], [48, "fnv1a64:c37fb12bff5170cd"],
        [49, "fnv1a64:8e256886adc5f04b"], [50, "fnv1a64:8c864b4efec8f5e6"], [51, "fnv1a64:8a1ec0592938b876"],
        [52, "fnv1a64:080fc712646d6207"], [53, "fnv1a64:8c8bd54d82dff703"], [54, "fnv1a64:c22a8b7a3f0beaec"],
        [55, "fnv1a64:7112c7b69921b9d7"], [56, "fnv1a64:456c5704d7453251"], [57, "fnv1a64:a1ed504fe08c5794"],
        [58, "fnv1a64:678baee87234ad0a"], [59, "fnv1a64:465e0361c3903892"], [60, "fnv1a64:12695113fc214166"],
        [61, "fnv1a64:e9c49492803a42bd"], [62, "fnv1a64:6695976bd48afda1"], [63, "fnv1a64:1c7e80632c4dbdd6"],
        [64, "fnv1a64:727fbab9d52d6bfe"], [65, "fnv1a64:a6961b4dd8f4a34e"], [66, "fnv1a64:637dd063b804bf39"],
        [67, "fnv1a64:12f04920d155612e"], [68, "fnv1a64:4e255eff27650a63"], [69, "fnv1a64:67815210c00b8e9b"],
        [70, "fnv1a64:a7574dab0f80e5f6"], [71, "fnv1a64:3b504b4dd02b315c"], [72, "fnv1a64:ac4b1a200b9bb654"],
        [73, "fnv1a64:8353a6de2b43f352"], [74, "fnv1a64:9e2b842dccd98ced"], [75, "fnv1a64:7853db9967271ad1"],
        [76, "fnv1a64:db89a773211c77f9"], [77, "fnv1a64:508e3a4a38336056"], [78, "fnv1a64:1eb73ad7db9308e9"],
        [79, "fnv1a64:39b77864e961e783"], [80, "fnv1a64:3e800c3d0523bc8f"], [81, "fnv1a64:9e6f1bcd4fec2551"],
        [82, "fnv1a64:a6d63dc8ad6de2af"], [83, "fnv1a64:03613d8e95e16d74"], [84, "fnv1a64:810a0bef8839528e"],
        [85, "fnv1a64:c8f18c9d35ccecfe"], [86, "fnv1a64:b1a9415baaa8091e"], [87, "fnv1a64:24e96aadc1713e0e"],
        [88, "fnv1a64:7dcd44e9be368b4f"], [89, "fnv1a64:8b2f3a2d251615bf"], [90, "fnv1a64:ad77e1918a590ef8"],
        [91, "fnv1a64:c6eeabefee84adf1"], [92, "fnv1a64:ae190887c9003f73"], [93, "fnv1a64:b162988cc98332bf"],
        [94, "fnv1a64:831d5f4a6578f650"], [95, "fnv1a64:686fefa5f8fd87ea"], [96, "fnv1a64:fc15cd4e15d75e20"],
        [97, "fnv1a64:4866244ce5b8e3d6"], [98, "fnv1a64:7a7da03f200e4bb9"], [99, "fnv1a64:bb1487b0d34fd876"],
        [100, "fnv1a64:fd37b737caae20d9"], [101, "fnv1a64:3022c41d4e16eb5d"], [102, "fnv1a64:9390dc1a196286ba"],
        [103, "fnv1a64:f02733587a0be77b"], [104, "fnv1a64:6c2975f37fb7861c"], [105, "fnv1a64:bc1df7bfdec981c4"],
        [106, "fnv1a64:2c4f9970a373b4a9"], [107, "fnv1a64:fdf9a6ce8319e9fc"], [108, "fnv1a64:d8845c9fbbeba86d"],
        [109, "fnv1a64:ea1fbc23919d5646"], [110, "fnv1a64:5cdfceaaf5a1bf13"], [111, "fnv1a64:fb896ff620d82d53"],
        [112, "fnv1a64:f9d992df1960f25c"], [113, "fnv1a64:c95fd402a01cd916"], [114, "fnv1a64:a3161b4bac666781"],
        [115, "fnv1a64:1dad7e1c4b819ecd"], [116, "fnv1a64:93248191bf8bc275"], [117, "fnv1a64:49827207b0cf4aa5"],
        [118, "fnv1a64:4e3ea9b904155b35"], [119, "fnv1a64:ff2daf58933364ef"], [120, "fnv1a64:8c94a8828abc5570"],
        [121, "fnv1a64:bec590e15fc1952b"], [122, "fnv1a64:cf31e397c9ebd9ba"], [123, "fnv1a64:219655ba50c444ce"],
        [124, "fnv1a64:e18ab6507f02c29f"], [125, "fnv1a64:5a6ad6a77d56fbee"], [126, "fnv1a64:f84a2b10cac157de"],
        [127, "fnv1a64:9f3ad595ab1fc371"], [128, "fnv1a64:35b8f81a850d140d"], [129, "fnv1a64:00c6839e8f9b941e"],
        [130, "fnv1a64:4fa6093296666607"], [131, "fnv1a64:a18c87740266b6dc"], [132, "fnv1a64:9444eeec188cccbb"],
        [133, "fnv1a64:2cfaa8d846ead288"], [134, "fnv1a64:a194ecef7441448b"],
        [135, "fnv1a64:b86ab74741d1ec2c"], [136, "fnv1a64:004749e6fba5c090"],
        [137, "fnv1a64:c285b65be2d86e3d"], [138, "fnv1a64:a67c499d6b02c2d7"], [139, "fnv1a64:865b394df846a776"],
        [140, "fnv1a64:52f4155b2488d934"],
      ]);
  });

  it("numbers its versions 1 to N without a gap", () => {
    expect(WORKSPACE_DO_SCHEMA_MIGRATIONS.map((migration) => migration.version))
      .toEqual(WORKSPACE_DO_SCHEMA_MIGRATIONS.map((_, index) => index + 1));
  });
});
