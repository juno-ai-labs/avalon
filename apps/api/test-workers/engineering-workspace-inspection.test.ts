/// <reference types="@cloudflare/vitest-pool-workers/types" />

import { env } from "cloudflare:workers";
import { createExecutionContext, reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

import { asUserId, asWorkspaceId } from "@rally/contracts";
import { isDiagnosticCode } from "@rally/contracts/zod-diagnostics";

import { workspaceDOName } from "../src/durable-objects/names";
import { EngineeringInspectionBridge } from "../src/engineering-inspection-bridge";
import type { Env } from "../src/env";
import { seedInspectableWorkspace } from "./helpers/engineering-inspection-fixture";

const WORKSPACE_ID = asWorkspaceId("00000000-0000-7000-8000-00000000ef01");
const USER_ID = asUserId("00000000-0000-7000-8000-00000000ef02");
const SESSION_ID = "00000000-0000-7000-8000-00000000ef03";
const NOW = "2026-09-20T10:00:00.000Z";
const TEST_ENV: Env = env;

beforeEach(async () => {
  await reset();
  await seedInspectableWorkspace(env.DB, {
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    sessionId: SESSION_ID,
    at: NOW,
  });
  await env.WORKSPACE_DOS.get(env.WORKSPACE_DOS.idFromName(workspaceDOName("global", WORKSPACE_ID)))
    .initializeWorkspace(WORKSPACE_ID, "wnam");
});

describe("engineering inspection of a workspace", () => {
  it("lists, resolves, and executes from regional identity alone", async () => {
    const inspection = new EngineeringInspectionBridge(createExecutionContext(), TEST_ENV);

    await expect(inspection.listWorkspaces({})).resolves.toMatchObject({
      region: "global",
      items: [{ workspaceId: WORKSPACE_ID, authorityState: "active" }],
    });

    const target = await inspection.resolveWorkspace({ workspaceId: WORKSPACE_ID });
    expect(target).toEqual({
      found: true,
      value: {
        region: "global",
        workspaceId: WORKSPACE_ID,
        authorityGeneration: 1,
      },
    });
    if (!target.found) throw new Error("Expected the workspace to resolve");

    await expect(inspection.runWorkspaceSql({
      workspaceId: WORKSPACE_ID,
      authorityGeneration: target.value.authorityGeneration,
      query: {
        sql: "SELECT workspace_id, placement_affinity FROM workspace_identity WHERE id = 1",
        bindings: [],
      },
    })).resolves.toMatchObject({
      found: true,
      value: {
        workspaceId: WORKSPACE_ID,
        result: {
          rows: [{ workspace_id: WORKSPACE_ID, placement_affinity: "wnam" }],
        },
      },
    });
  });

  it("names the field a stored row failed, so the MCP can log it", async () => {
    const inspection = new EngineeringInspectionBridge(createExecutionContext(), TEST_ENV);
    // STRICT admits a non-UUID id; `IdSchema` does not.
    await env.WORKSPACE_DOS.get(env.WORKSPACE_DOS.idFromName(workspaceDOName("global", WORKSPACE_ID)))
      .runInspectionSql({
        sql: `INSERT INTO canvas_directory
                (canvas_id, workspace_id, title, created_by_user_id, created_at, updated_at,
                 visibility, authority_generation)
              VALUES ('legacy-canvas', ?, 'Plan', ?, 1, 1, 'workspace', 1)`,
        bindings: [WORKSPACE_ID, USER_ID],
      });

    const failure = await inspection.listCanvases({ workspaceId: WORKSPACE_ID }).then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toBe("list_canvases_invalid:value.items.0.canvasId:invalid_format");
    // What the MCP's `toolErrorCode` applies to the bare Error after the hop.
    expect(isDiagnosticCode(message)).toBe(true);
  });

  it("names the input field the bridge rejected", async () => {
    const inspection = new EngineeringInspectionBridge(createExecutionContext(), TEST_ENV);
    await expect(inspection.listCanvases({ workspaceId: "not-a-workspace" }))
      .rejects.toThrow(/^list_canvases_invalid:workspaceId:invalid_format$/);
  });
});
