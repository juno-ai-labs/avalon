import { asUserId, asWorkspaceId } from "@rally/contracts";
import { describe, expect, it } from "vitest";
import { emitProductUsageTelemetry } from "../src/telemetry/product-usage";
import { createTestEnv } from "./helpers/cloudflare-test";
import { preRetirementProductSqliteDatabase, sqliteD1 } from "./helpers/sqlite-d1";

describe("product usage telemetry lifecycle", () => {
  it("returns before regional acceptance while keeping that work registered", async () => {
    const userId = asUserId("018f3f4e-7b5a-7cc1-9a6f-2aa0324b79d1");
    const workspaceId = asWorkspaceId("018f3f4e-7b5a-7cc1-9a6f-2aa0324b79d2");
    const eventId = "018f3f4e-7b5a-7cc1-9a6f-2aa0324b79d3";
    const database = preRetirementProductSqliteDatabase();
    database.exec(`
      INSERT INTO users (id, google_subject, email, name, created_at, updated_at)
      VALUES ('${userId}', 'subject', 'member@example.com', 'Member',
              '2026-08-12T20:00:00.000Z', '2026-08-12T20:00:00.000Z');
      INSERT INTO workspaces
        (id, name, slug, region, timezone, created_by_user_id, created_at, updated_at)
      VALUES ('${workspaceId}', 'Workspace', 'workspace', 'global', 'UTC', '${userId}',
              '2026-08-12T20:00:00.000Z', '2026-08-12T20:00:00.000Z');
    `);
    const deferred: Promise<unknown>[] = [];

    emitProductUsageTelemetry(createTestEnv({
      DB: sqliteD1(database),
      AVALON_REGION: "global",
      APP_ENV: "production",
      APP_VERSION: "1.96.0",
      BUILD_SHA: "build-1",
    }), {
      workspaceId,
      name: "terminal_workspace_terminal",
      properties: {
        workstreamId: "018f3f4e-7b5a-7cc1-9a6f-2aa0324b79d4",
        action: "expire",
        result: "success",
        duration: "unknown",
        repositorySelected: false,
        connectorType: "none",
        localFilesRetained: false,
      },
      operationId: eventId,
      eventId,
    }, (promise) => deferred.push(promise));

    expect(deferred).toHaveLength(1);
    expect(database.prepare(
      "SELECT event_id FROM telemetry_accepted_events WHERE event_id = ?",
    ).get(eventId)).toBeUndefined();

    await Promise.all(deferred);
    expect(database.prepare(
      "SELECT event_id FROM telemetry_accepted_events WHERE event_id = ?",
    ).get(eventId)).toEqual({ event_id: eventId });
    database.close();
  });

  it("accepts an event correlated on a Canvas id that is not a UUIDv7", async () => {
    const userId = asUserId("018f3f4e-7b5a-7cc1-9a6f-2aa0324b79e1");
    const workspaceId = asWorkspaceId("018f3f4e-7b5a-7cc1-9a6f-2aa0324b79e2");
    const eventId = "018f3f4e-7b5a-7cc1-9a6f-2aa0324b79e3";
    // A seeded Canvas id is a deterministic UUIDv8; the Terminal expiry alarm
    // and "start fresh" correlate on the Canvas id. Production refused such
    // events as `product_usage_telemetry_failed:context.operationId:custom`.
    const canvasId = "018f3f4e-7b5a-87c1-9a6f-2aa0324b79e4";
    const database = preRetirementProductSqliteDatabase();
    database.exec(`
      INSERT INTO users (id, google_subject, email, name, created_at, updated_at)
      VALUES ('${userId}', 'subject', 'member@example.com', 'Member',
              '2026-08-12T20:00:00.000Z', '2026-08-12T20:00:00.000Z');
      INSERT INTO workspaces
        (id, name, slug, region, timezone, created_by_user_id, created_at, updated_at)
      VALUES ('${workspaceId}', 'Workspace', 'workspace', 'global', 'UTC', '${userId}',
              '2026-08-12T20:00:00.000Z', '2026-08-12T20:00:00.000Z');
    `);
    const deferred: Promise<unknown>[] = [];

    emitProductUsageTelemetry(createTestEnv({
      DB: sqliteD1(database),
      AVALON_REGION: "global",
      APP_ENV: "production",
      APP_VERSION: "1.96.0",
      BUILD_SHA: "build-1",
    }), {
      workspaceId,
      name: "terminal_workspace_terminal",
      properties: {
        workstreamId: canvasId,
        action: "expire",
        result: "success",
        duration: "unknown",
        repositorySelected: false,
        connectorType: "none",
        localFilesRetained: false,
      },
      operationId: canvasId,
      eventId,
    }, (promise) => deferred.push(promise));

    await Promise.all(deferred);
    const row = database.prepare(
      "SELECT envelope_json FROM telemetry_accepted_events WHERE event_id = ?",
    ).get(eventId) as { envelope_json: string } | undefined;
    // The version nibble becomes 7 and the last nibble is XORed with 15.
    expect(JSON.parse(row!.envelope_json)).toMatchObject({
      context: { operationId: "018f3f4e-7b5a-77c1-9a6f-2aa0324b79eb" },
    });
    database.close();
  });
});
