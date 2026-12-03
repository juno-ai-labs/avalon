/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:workers";
import { createExecutionContext, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  artifactAssetKey, asArtifactId, asSubstreamId, asUserId, asWorkspaceId, asWorkstreamId,
  type ArtifactManifest, type AutomationDraft,
} from "@rally/contracts";

import type { WorkspaceDO } from "../src/durable-objects/workspace-do";
import { artifactHostDOName, conversationObjectName, workspaceDOName } from "../src/durable-objects/names";
import { createCanvas } from "../src/services/canvas-service";
import { createAutomation } from "../src/services/automation-service";
import artifactWorker from "../src/artifacts/index";
import { ArtifactOpenService } from "../src/services/artifact-open-service";
import { AuthorizationService, type ResourceReadMetadata } from "../src/services/authorization-service";
import { ApiError } from "../src/lib/api-error";
import { seedWorkspaceControlPlane } from "./helpers/substream-fixture";
import { SCOPE_SHARE_TABLES } from "./helpers/scope-share-tables";
import { useHeldEffectQueue } from "./helpers/effect-queue-hold";
import { memberInputs, useOpenRouterDouble, withSuccessfulSidekickOutcome } from "./helpers/openrouter-double";
import { useSelectedModel } from "./helpers/selected-model";
import { runSidekickAlarms } from "./helpers/sidekick";
import { startWaitBudget, waitBudget } from "./helpers/wait-budget";

/**
 * A viewer's upload handed to a Sidekick, on real workerd: the serving
 * Worker's upload route, the site's `onUpload` hook calling
 * `env.SIDEKICKS.triage.send({ files })` from its facet, the Organization's
 * check and hold, the run's provisioning, and the model's first turn.
 */
let workspaceId = asWorkspaceId(crypto.randomUUID());
const author = asUserId("00000000-0000-7000-8000-000000009701");
let canvasId = asWorkstreamId(crypto.randomUUID());
let artifactId = asArtifactId(crypto.randomUUID());
let resourceId = crypto.randomUUID();
let sidekickId = crypto.randomUUID();
const actor = { userId: author, actorRole: "member" as const, participantOfOwningWorkstream: false };
const NOW = "2026-12-02T12:00:00.000Z";
/** A whole 1x1 PNG, so the model is handed it as an image rather than a manifest line. */
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0x50, 0x0f, 0x00, 0x04, 0x85, 0x01, 0x80, 0x84, 0xa9, 0x8c, 0x21, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const SITE = `
import { DurableObject } from "cloudflare:workers";
export class SiteData extends DurableObject {
  async onUpload(file, { fields }) {
    const files = fields.send === "other" ? [fields.other] : [file.id];
    try {
      const run = await this.env.SIDEKICKS.triage.send({ operationId: file.id, input: { note: fields.note ?? "" }, files });
      if (fields.mode === "decline") return { keep: false, reply: { runId: run.runId } };
      return { keep: true, served: true, reply: { runId: run.runId } };
    } catch (error) {
      return { keep: false, reply: { code: error.message } };
    }
  }
  async fetch() { return new Response("site"); }
}
`;

useHeldEffectQueue();
useSelectedModel();
const provider = useOpenRouterDouble(withSuccessfulSidekickOutcome(() => ({ say: "Filed the bug." })));

function workspace() {
  return env.WORKSPACE_DOS.get(env.WORKSPACE_DOS.idFromName(workspaceDOName(env.AVALON_REGION, workspaceId)));
}
function host() {
  return env.ARTIFACT_HOSTS.get(env.ARTIFACT_HOSTS.idFromName(artifactHostDOName(env.AVALON_REGION, artifactId)));
}
function conversation(substreamId: string) {
  return env.SUBSTREAM_AGENTS.get(env.SUBSTREAM_AGENTS.idFromName(
    conversationObjectName(env.AVALON_REGION, workspaceId, sidekickId, asSubstreamId(substreamId))));
}
function draft(): AutomationDraft {
  return {
    name: "Bug triage", description: "Files bug reports", overview: "Reads each report a viewer uploads",
    instructions: "Read the screenshot and the note, then reply with what is broken.",
    triggers: [{ type: "invocation", artifactId, bindingName: "triage" }], requiredCapabilities: [], expectedOutputs: [],
    defaultBehavior: {}, recommendedPlugins: [], memoryTables: [], customTools: [], suggestedScope: "personal",
    followUpQuestion: null, elicitation: null, ready: true,
  };
}

async function publishSite() {
  await runInDurableObject(workspace(), (_instance, state) => {
    state.storage.sql.exec(`INSERT INTO resources
      (id, workspace_id, resource_type, provider, title, metadata_json, attachment_status, uploaded_by_user_id, created_at, updated_at)
      VALUES (?, ?, 'generated_site', 'avalon_generated', 'Bug form', '{}', 'attached', ?, ?, ?)`, resourceId, workspaceId, author, NOW, NOW);
    state.storage.sql.exec(`INSERT INTO artifact_registry
      (artifact_id, workspace_id, workstream_id, resource_id, mode, stateful, current_version, manifest_ref, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'active', 1, 1, 'fixture-manifest', 1, 1)`, artifactId, workspaceId, canvasId, resourceId);
  });
  await workspace().canvasNoteArtifact({ workspaceId, canvasId, resourceId, editor: { kind: "rally", id: null } });
  await env.PAYLOADS.put(artifactAssetKey(artifactId, 1, "index.js"), SITE);
  const manifest: ArtifactManifest = { version: 1, artifactId, artifactVersion: 1, mode: "active", stateful: true,
    serverModuleSha256: "a".repeat(64), totalBytes: 0, publishedAt: NOW, assets: [], uploads: true };
  await host().recordPublish({ artifactId, workspaceId, workstreamId: canvasId, resourceId, region: env.AVALON_REGION, manifest });
  await workspace().canvasSetAudience({ workspaceId, canvasId, actor: { userId: author, actorRole: "member" },
    update: { visibility: "creator", userIds: [], artifactVisibility: "public" } });
  const delivery = await workspace().canvasArtifactAccessDelivery({ workspaceId, canvasId });
  if (!delivery) throw new Error("Published site must have a Canvas audience");
  await host().applyAccessSnapshot(delivery.snapshot);
}

const origin = () => `https://${artifactId}-g.rallyusercontent.test`;

async function upload(fields: Record<string, string>) {
  const ctx = createExecutionContext();
  const loader = env.ARTIFACT_LOADER;
  if (!loader) throw new Error("This suite requires the Worker Loader binding");
  const form = new FormData();
  form.set("file", new File([PNG], "shot.png", { type: "image/png" }));
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  const response = await artifactWorker.fetch(new Request(`${origin()}/__rally/files`, {
    method: "POST", body: form,
    headers: { origin: origin(), "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
  }), {
    APP_ENV: "test", AVALON_REGION: env.AVALON_REGION, ARTIFACT_SERVING_DOMAIN: "rallyusercontent.test",
    ARTIFACT_HOSTS: env.ARTIFACT_HOSTS, PAYLOADS: env.PAYLOADS, PLATFORM_DB: env.PLATFORM_DB,
    ARTIFACT_LOADER: loader, ARTIFACT_SIDEKICKS: ctx.exports.ArtifactSidekickDispatcher({ props: {} }),
  }, ctx);
  return { status: response.status, body: await response.json<{
    file?: { id: string; url: string }; reply?: { runId?: string; code?: string }; error?: string;
  }>() };
}

/**
 * The Uploaded files list's reader, as a Canvas editor or not. Resource
 * authorization is the controlled boundary here, as in the service's own
 * unit test; the host index and the Organization's sends are real.
 */
function reader(canEdit: boolean) {
  const metadata: ResourceReadMetadata = {
    canEditArtifact: canEdit, placementAffinity: null, resource: { uploaded_by_user_id: author },
    artifact: { artifact_id: artifactId, workstream_id: canvasId, mode: "active", stateful: 1, hostname_stub: null },
  };
  vi.spyOn(AuthorizationService.prototype, "readResource").mockResolvedValue(metadata);
  return new ArtifactOpenService(env, {
    userId: author, workspaceId, sessionId: "session", region: env.AVALON_REGION, role: "member", analyticsWorkspaceId: null,
  });
}

afterEach(() => { vi.restoreAllMocks(); });

async function workspaceRows<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  return runInDurableObject(workspace(), (_instance: WorkspaceDO, state) => state.storage.sql.exec(sql, ...params).toArray() as T[]);
}

beforeEach(async () => {
  startWaitBudget();
  await reset();
  workspaceId = asWorkspaceId(crypto.randomUUID());
  canvasId = asWorkstreamId(crypto.randomUUID());
  artifactId = asArtifactId(crypto.randomUUID());
  resourceId = crypto.randomUUID();
  sidekickId = crypto.randomUUID();
  await seedWorkspaceControlPlane(env.DB, { workspaceId, userId: author, sessionId: crypto.randomUUID() });
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE workstreams (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, do_identity_anchor INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare(`CREATE TABLE workstream_create_receipts (
      workspace_id TEXT NOT NULL, creator_user_id TEXT NOT NULL, client_message_id TEXT NOT NULL,
      workstream_id TEXT NOT NULL, generation INTEGER NOT NULL, request_hash TEXT NOT NULL,
      state TEXT NOT NULL, message_id TEXT, harness_run_id TEXT, error_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, creator_user_id, client_message_id), UNIQUE (workstream_id))`),
    env.DB.prepare(`CREATE TABLE workstream_authority_routes (
      workspace_id TEXT NOT NULL, workstream_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, object_name TEXT NOT NULL,
      state TEXT NOT NULL, stage_index INTEGER NOT NULL DEFAULT 0, source_cursor INTEGER NOT NULL DEFAULT 0,
      source_fence_sequence INTEGER NOT NULL, source_hash TEXT, target_hash TEXT, row_counts_json TEXT,
      imported_at TEXT, verified_at TEXT, activated_at TEXT, last_error_code TEXT, updated_at TEXT NOT NULL)`),
    ...SCOPE_SHARE_TABLES.map((sql) => env.DB.prepare(sql)),
  ]);
  await createCanvas(env, { workspaceId, canvasId, title: "Bug form", creatorUserId: author });
  await createAutomation(env, { workspaceId, authorUserId: author, scope: "personal", automationId: sidekickId, madeInCanvasId: canvasId });
  await publishSite();
  await runInDurableObject(workspace(), (instance: WorkspaceDO) => instance.sidekickSaveDefinition({
    workspaceId, automationId: sidekickId, actor, draft: draft(), evaluatorRules: null, submittedByRunId: null,
  }));
});

describe("a viewer's upload sent to a Sidekick", () => {
  it("opens the run with the file attached, so the model is given it on the first turn", async () => {
    const { status, body } = await upload({ note: "the save button is gone" });
    expect(status).toBe(201);
    const fileId = body.file!.id;
    const runId = body.reply!.runId!;

    const [run] = await workspaceRows<{ opening_json: string }>("SELECT opening_json FROM sidekick_runs WHERE run_id = ?", runId);
    expect(JSON.parse(run!.opening_json).structuredContent.files).toEqual([
      { id: fileId, name: "shot.png", type: "image/png", size: PNG.byteLength },
    ]);
    expect(await workspaceRows("SELECT resource_id, artifact_id, automation_id FROM artifact_upload_sends WHERE run_id = ?", runId))
      .toEqual([{ resource_id: fileId, artifact_id: artifactId, automation_id: sidekickId }]);

    await runSidekickAlarms(env, workspaceId);
    await expect.poll(() => provider.calls.length, { timeout: waitBudget() }).toBeGreaterThan(0);
    // The opening is one user turn whose parts are its text, the attachment
    // manifest that names the file, and the image itself.
    const opening = memberInputs(provider.calls[0]!).find((message) => Array.isArray(message.content)
      && JSON.stringify(message.content).includes("the save button is gone"));
    expect(opening).toBeDefined();
    const parts = opening!.content as { type: string; text?: string; image_url?: { url: string } }[];
    expect(parts.map((part) => part.type)).toEqual(["text", "text", "image_url"]);
    expect(parts[1]!.text).toContain("\"fileName\":\"shot.png\"");
    expect(parts[2]!.image_url!.url).toMatch(/^data:image\/png;base64,/u);

    // The run's own conversation links the file, which is what lists it and
    // what read_resource authorizes against.
    const linked = await runInDurableObject(conversation(runId), (_instance, state) => state.storage.sql.exec<{ resource_id: string }>(
      "SELECT resource_id FROM workstream_resource_links").toArray().map((row) => row.resource_id));
    expect(linked).toEqual([fileId]);
    // The run's row in the shared conversation carries it too, for its tile.
    await expect.poll(() => runInDurableObject(conversation("0"), (_instance, state) => state.storage.sql.exec<{ resource_id: string }>(
      `SELECT attachment.resource_id FROM participant_transcript_attachments attachment
         JOIN sidekick_run_rows row ON row.turn_id = attachment.turn_id WHERE row.run_id = ?`, runId,
    ).toArray().map((row) => row.resource_id)), { timeout: waitBudget() }).toEqual([fileId]);
  });

  it("refuses a file another artifact owns, and admits no run", async () => {
    const otherFile = crypto.randomUUID();
    await runInDurableObject(workspace(), (_instance, state) => {
      state.storage.sql.exec(`INSERT INTO resources
        (id, workspace_id, resource_type, provider, title, mime_type, metadata_json, attachment_status, uploaded_by_user_id, created_at, updated_at)
        VALUES (?, ?, 'artifact_upload', 'avalon_upload', 'theirs.png', 'image/png', ?, 'attached', NULL, ?, ?)`,
      otherFile, workspaceId, JSON.stringify({ artifactId: crypto.randomUUID(), size: 4 }), NOW, NOW);
    });
    const { body } = await upload({ send: "other", other: otherFile });
    expect(body.reply).toEqual({ code: "sidekick_invocation_file_not_found" });
    expect(await workspaceRows("SELECT run_id FROM sidekick_runs")).toEqual([]);
  });

  it("keeps a sent file's row and bytes when the site deletes it, and when the hook then declines", async () => {
    const kept = await upload({});
    const fileId = kept.body.file!.id;
    expect(await host().deleteUploadedFile(fileId)).toBe(true);
    expect(await host().uploadedFile(fileId)).toBeNull();
    const [row] = await workspaceRows<{ attachment_status: string; content_ref: string }>(
      "SELECT attachment_status, content_ref FROM resources WHERE id = ?", fileId);
    expect(row?.attachment_status).toBe("attached");
    expect(await env.PAYLOADS.head(row!.content_ref)).not.toBeNull();
    // The site has let it go, so its code cannot send it to a new run.
    const resent = await upload({ send: "other", other: fileId });
    expect(resent.body.reply).toEqual({ code: "sidekick_invocation_file_not_found" });

    const declined = await upload({ mode: "decline" });
    expect(declined.status).toBe(403);
    const runId = declined.body.reply!.runId!;
    const [sent] = await workspaceRows<{ resource_id: string }>("SELECT resource_id FROM artifact_upload_sends WHERE run_id = ?", runId);
    expect(await workspaceRows("SELECT attachment_status FROM resources WHERE id = ?", sent!.resource_id))
      .toEqual([{ attachment_status: "attached" }]);
  });

  it("deletes a deleted site's unsent uploads, and keeps a sent one with its run but unsendable", async () => {
    const sent = await upload({});
    const sentId = sent.body.file!.id;
    const unsentId = crypto.randomUUID();
    await runInDurableObject(workspace(), (_instance, state) => {
      state.storage.sql.exec(`INSERT INTO resources
        (id, workspace_id, resource_type, provider, title, mime_type, metadata_json, attachment_status, uploaded_by_user_id, created_at, updated_at)
        VALUES (?, ?, 'artifact_upload', 'avalon_upload', 'receipt.png', 'image/png', ?, 'attached', NULL, ?, ?)`,
      unsentId, workspaceId, JSON.stringify({ artifactId, size: 4 }), NOW, NOW);
      state.storage.sql.exec("DELETE FROM resources WHERE id = ?", resourceId);
    });
    expect(await workspaceRows<{ id: string; removed: number | null }>(
      `SELECT id, json_extract(metadata_json, '$.removedFromSite') AS removed FROM resources
        WHERE resource_type = 'artifact_upload' ORDER BY id`))
      .toEqual([{ id: sentId, removed: 1 }]);
  });

  it("lists the site's kept files with the runs each was sent to, and takes one down", async () => {
    const sent = await upload({ note: "first" });
    const fileId = sent.body.file!.id;
    const { uploads, files } = await reader(true).uploadedFiles(resourceId);
    expect(uploads).toBe(true);
    expect(files).toEqual([expect.objectContaining({
      id: fileId, name: "shot.png", type: "image/png", size: PNG.byteLength, served: true,
      url: `/__rally/files/${fileId}/shot.png`, sentTo: [{ automationId: sidekickId, runId: sent.body.reply!.runId }],
    })]);
    await reader(true).deleteUploadedFile(resourceId, fileId);
    expect(await reader(true).uploadedFiles(resourceId)).toEqual({ uploads: true, files: [] });
    const again = await reader(true).deleteUploadedFile(resourceId, fileId).catch((error: unknown) => error);
    expect(again).toBeInstanceOf(ApiError);
    expect((again as ApiError).code).toBe("artifact_file_not_found");
  });

  it("refuses the list and the takedown to someone who cannot edit the Canvas", async () => {
    const fileId = (await upload({})).body.file!.id;
    for (const attempt of [() => reader(false).uploadedFiles(resourceId), () => reader(false).deleteUploadedFile(resourceId, fileId)]) {
      const refused = await attempt().catch((error: unknown) => error);
      expect((refused as ApiError).status).toBe(404);
    }
    expect(await host().uploadedFile(fileId)).not.toBeNull();
  });
});
