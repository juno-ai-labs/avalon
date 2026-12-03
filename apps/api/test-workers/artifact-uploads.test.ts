/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:workers";
import { createExecutionContext, reset, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { artifactAssetKey, DEFAULT_MAX_ATTACHMENT_BYTES, asArtifactId, asUserId, asWorkspaceId, asWorkstreamId, type ArtifactManifest } from "@rally/contracts";

import { artifactHostDOName, workspaceDOName } from "../src/durable-objects/names";
import { createCanvas } from "../src/services/canvas-service";
import artifactWorker from "../src/artifacts/index";
import { seedWorkspaceControlPlane } from "./helpers/substream-fixture";
import { SCOPE_SHARE_TABLES } from "./helpers/scope-share-tables";
import { useHeldEffectQueue } from "./helpers/effect-queue-hold";

/**
 * A site's viewer uploads, on real workerd: the serving Worker's route, the
 * host's index, the site's own `onUpload` hook running in its facet, the
 * Workspace row, and `env.FILES` inside the site's isolate.
 */
let workspaceId = asWorkspaceId(crypto.randomUUID());
const author = asUserId("00000000-0000-7000-8000-000000009601");
let canvasId = asWorkstreamId(crypto.randomUUID());
let artifactId = asArtifactId(crypto.randomUUID());
let resourceId = crypto.randomUUID();
const NOW = "2026-12-02T12:00:00.000Z";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const SITE = `
import { DurableObject } from "cloudflare:workers";
export class SiteData extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS uploads (id TEXT, note TEXT, url TEXT)");
  }
  async onUpload(file, { fields, uploadId }) {
    if (fields.mode === "decline") return { keep: false, status: 401, reply: { why: "sign in" } };
    if (fields.mode === "throw") throw new Error("hook exploded");
    if (fields.mode === "invalid") return { keep: "yes" };
    if (fields.mode === "bigint") return { keep: true, reply: { count: 1n } };
    if (fields.mode === "peek") {
      const early = await this.env.FILES.get(file.id, new Request("https://site.test/"));
      return { keep: true, reply: { status: early.status, text: await early.text() } };
    }
    this.ctx.storage.sql.exec("INSERT INTO uploads VALUES (?, ?, ?)", file.id, fields.note ?? "", file.url);
    return { keep: true, served: fields.mode !== "private", reply: { saved: file.id, ...(uploadId ? { uploadId } : {}) } };
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/rows") return Response.json(this.ctx.storage.sql.exec("SELECT * FROM uploads").toArray());
    if (url.pathname.startsWith("/own/")) return this.env.FILES.get(url.pathname.slice(5), request);
    if (url.pathname.startsWith("/drop/")) return Response.json({ deleted: await this.env.FILES.delete(url.pathname.slice(6)) });
    return new Response("site");
  }
}
`;

useHeldEffectQueue();

function workspace() {
  return env.WORKSPACE_DOS.get(env.WORKSPACE_DOS.idFromName(workspaceDOName(env.AVALON_REGION, workspaceId)));
}
function host(id = artifactId) {
  return env.ARTIFACT_HOSTS.get(env.ARTIFACT_HOSTS.idFromName(artifactHostDOName(env.AVALON_REGION, id)));
}

/** A published, public, stateful site whose manifest says it takes uploads. */
async function publishSite(options: { uploads: boolean }) {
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
    serverModuleSha256: "a".repeat(64), totalBytes: 0, publishedAt: NOW, assets: [],
    ...(options.uploads ? { uploads: true as const } : {}) };
  await host().recordPublish({ artifactId, workspaceId, workstreamId: canvasId, resourceId, region: env.AVALON_REGION, manifest });
  await workspace().canvasSetAudience({ workspaceId, canvasId, actor: { userId: author, actorRole: "member" },
    update: { visibility: "creator", userIds: [], artifactVisibility: "public" } });
  const delivery = await workspace().canvasArtifactAccessDelivery({ workspaceId, canvasId });
  if (!delivery) throw new Error("Published site must have a Canvas audience");
  await host().applyAccessSnapshot(delivery.snapshot);
}

function origin(id = artifactId) {
  return `https://${id}-g.rallyusercontent.test`;
}

/** One request through the production serving handler. */
async function serve(request: Request) {
  const ctx = createExecutionContext();
  const loader = env.ARTIFACT_LOADER;
  if (!loader) throw new Error("This suite requires the Worker Loader binding");
  return artifactWorker.fetch(request, {
    APP_ENV: "test", AVALON_REGION: env.AVALON_REGION, ARTIFACT_SERVING_DOMAIN: "rallyusercontent.test",
    ARTIFACT_HOSTS: env.ARTIFACT_HOSTS, PAYLOADS: env.PAYLOADS, PLATFORM_DB: env.PLATFORM_DB,
    ARTIFACT_LOADER: loader, ARTIFACT_SIDEKICKS: ctx.exports.ArtifactSidekickDispatcher({ props: {} }),
  }, ctx);
}

/** A page's `fetch("/__rally/files", { method: "POST", body: formData })`. */
function upload(fields: Record<string, string>, file: File = new File([PNG], "shot.png", { type: "image/png" }), headers: Record<string, string> = {}) {
  const form = new FormData();
  form.set("file", file);
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return serve(new Request(`${origin()}/__rally/files`, {
    method: "POST", body: form,
    headers: { origin: origin(), "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", ...headers },
  }));
}

async function siteRows() {
  return (await host().fetchThroughFacet(new Request("https://app.test/rows"))).json<{ id: string; note: string; url: string }[]>();
}

async function workspaceRow(id: string) {
  return runInDurableObject(workspace(), (_instance, state) => state.storage.sql.exec<{
    resource_type: string; provider: string; attachment_status: string; uploaded_by_user_id: string | null; metadata_json: string;
  }>("SELECT resource_type, provider, attachment_status, uploaded_by_user_id, metadata_json FROM resources WHERE id = ?", id).toArray()[0] ?? null);
}

async function uploadedResourceCount() {
  return runInDurableObject(workspace(), (_instance, state) => state.storage.sql.exec<{ n: number }>(
    "SELECT COUNT(*) AS n FROM resources WHERE resource_type = 'artifact_upload'").one().n);
}

beforeEach(async () => {
  await reset();
  workspaceId = asWorkspaceId(crypto.randomUUID());
  canvasId = asWorkstreamId(crypto.randomUUID());
  artifactId = asArtifactId(crypto.randomUUID());
  resourceId = crypto.randomUUID();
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
});

describe("a site's viewer uploads", () => {
  it("stores a kept file as the artifact's Workspace resource and serves it by URL", async () => {
    await publishSite({ uploads: true });
    const response = await upload({ note: "the button is gone" });
    expect(response.status).toBe(201);
    const body = await response.json<{ file: { id: string; name: string; type: string; size: number; url: string }; reply: unknown }>();
    expect(body.file).toMatchObject({ name: "shot.png", type: "image/png", size: PNG.byteLength });
    expect(body.file.url).toBe(`/__rally/files/${body.file.id}/shot.png`);
    expect(body.reply).toEqual({ saved: body.file.id });
    expect(await siteRows()).toEqual([{ id: body.file.id, note: "the button is gone", url: body.file.url }]);
    const row = await workspaceRow(body.file.id);
    expect(row).toMatchObject({ resource_type: "artifact_upload", provider: "avalon_upload", attachment_status: "attached", uploaded_by_user_id: null });
    expect(JSON.parse(row!.metadata_json)).toMatchObject({ artifactId, originalName: "shot.png" });

    const shown = await serve(new Request(`${origin()}${body.file.url}`, { headers: { "sec-fetch-dest": "image" } }));
    expect(shown.status).toBe(200);
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(PNG);
    expect(shown.headers.get("content-type")).toBe("image/png");
    expect(shown.headers.get("content-disposition")).toMatch(/^inline;/u);
    expect(shown.headers.get("cache-control")).toBe("private, no-cache");
    expect(shown.headers.get("content-security-policy")).toMatch(/; sandbox$/u);
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("does not serve a kept file the site did not choose to show, but the site reads it through FILES", async () => {
    await publishSite({ uploads: true });
    const body = await (await upload({ mode: "private" })).json<{ file: { id: string; url: string } }>();
    expect((await serve(new Request(`${origin()}${body.file.url}`))).status).toBe(404);
    const own = await host().fetchThroughFacet(new Request(`https://app.test/own/${body.file.id}`));
    expect(own.status).toBe(200);
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(PNG);
    // Served through the site's own handler, the file keeps the sandbox the
    // Rally route gives it, so a site cannot serve an upload as a live page.
    const viaSite = await serve(new Request(`${origin()}/own/${body.file.id}`));
    expect(viaSite.status).toBe(200);
    expect(viaSite.headers.get("content-security-policy")).toMatch(/; sandbox$/u);
  });

  it("answers FILES.get from inside onUpload with 409, not 404, and the file once kept", async () => {
    await publishSite({ uploads: true });
    const response = await upload({ mode: "peek" });
    expect(response.status).toBe(201);
    const body = await response.json<{ file: { id: string }; reply: { status: number; text: string } }>();
    expect(body.reply).toEqual({ status: 409, text: "Not kept yet: onUpload is still deciding" });
    expect((await host().fetchThroughFacet(new Request(`https://app.test/own/${body.file.id}`))).status).toBe(200);
  });

  it("downloads a type that could run as a page instead of showing it", async () => {
    await publishSite({ uploads: true });
    const svg = new File(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], "logo.svg", { type: "image/svg+xml" });
    const body = await (await upload({}, svg)).json<{ file: { url: string } }>();
    const shown = await serve(new Request(`${origin()}${body.file.url}`));
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("application/octet-stream");
    expect(shown.headers.get("content-disposition")).toMatch(/^attachment;/u);
  });

  it("deletes the file when the hook declines, and answers with the hook's status and reply", async () => {
    await publishSite({ uploads: true });
    const response = await upload({ mode: "decline" });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "artifact_upload_declined", reply: { why: "sign in" } });
    expect(await uploadedResourceCount()).toBe(0);
    expect(await host().listUploadedFiles()).toEqual({ uploads: true, files: [] });
  });

  it("answers a failed or malformed hook with a code and keeps nothing", async () => {
    await publishSite({ uploads: true });
    const thrown = await upload({ mode: "throw" });
    expect(thrown.status).toBe(500);
    expect(await thrown.json()).toEqual({ error: "artifact_upload_hook_failed" });
    const invalid = await upload({ mode: "invalid" });
    expect(invalid.status).toBe(500);
    expect((await invalid.json<{ error: string }>()).error).toMatch(/^artifact_upload_decision_invalid:/u);
    // A reply the page cannot be sent as JSON is refused before the file is kept.
    const unsendable = await upload({ mode: "bigint" });
    expect(unsendable.status).toBe(500);
    expect(await unsendable.json()).toEqual({ error: "artifact_upload_reply_invalid" });
    expect(await uploadedResourceCount()).toBe(0);
  });

  it("runs the hook once for a retried uploadId and returns the first answer", async () => {
    await publishSite({ uploads: true });
    const uploadId = crypto.randomUUID();
    const first = await (await upload({ uploadId, note: "once" })).json<{ reply: unknown }>();
    expect(first.reply).toMatchObject({ uploadId });
    const again = await upload({ uploadId, note: "once" });
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(first);
    expect(await siteRows()).toHaveLength(1);
  });

  it("asks the hook again when a retried uploadId was declined, so signing in can change the answer", async () => {
    await publishSite({ uploads: true });
    const uploadId = crypto.randomUUID();
    expect((await upload({ uploadId, mode: "decline" })).status).toBe(401);
    const signedIn = await upload({ uploadId });
    expect(signedIn.status).toBe(201);
    expect(await siteRows()).toHaveLength(1);
  });

  it("refuses a streamed body past the limit without a declared length, and keeps nothing", async () => {
    await publishSite({ uploads: true });
    // A chunked body names no length, so only reading it can find the limit.
    const chunk = new Uint8Array(1_000_000);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > DEFAULT_MAX_ATTACHMENT_BYTES) return controller.close();
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const response = await serve(new Request(`${origin()}/__rally/files`, {
      method: "POST", body,
      headers: {
        "content-type": "multipart/form-data; boundary=x", origin: origin(),
        "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty",
      },
    }));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "artifact_file_too_large" });
    expect(await uploadedResourceCount()).toBe(0);
  });

  it("refuses an upload to a site without the hook, and one posted from another origin", async () => {
    await publishSite({ uploads: false });
    const off = await upload({});
    expect(off.status).toBe(404);
    expect(await off.json()).toEqual({ error: "artifact_uploads_not_enabled" });
    // The editor's list says so, and leaves itself out.
    expect(await host().listUploadedFiles()).toEqual({ uploads: false, files: [] });
    const crossOrigin = await upload({}, undefined, { origin: "https://elsewhere.example", "sec-fetch-site": "cross-site" });
    expect(crossOrigin.status).toBe(403);
  });

  it("never reaches one site's file from another published site", async () => {
    await publishSite({ uploads: true });
    const first = artifactId;
    const kept = await (await upload({})).json<{ file: { id: string; url: string } }>();
    expect((await host().fetchThroughFacet(new Request(`https://app.test/own/${kept.file.id}`))).status).toBe(200);
    artifactId = asArtifactId(crypto.randomUUID());
    resourceId = crypto.randomUUID();
    await publishSite({ uploads: true });
    // The second site's own code asks for the first site's file by id.
    expect((await host().fetchThroughFacet(new Request(`https://app.test/own/${kept.file.id}`))).status).toBe(404);
    expect(await (await host().fetchThroughFacet(new Request(`https://app.test/drop/${kept.file.id}`))).json()).toEqual({ deleted: false });
    expect((await serve(new Request(`${origin()}${kept.file.url}`))).status).toBe(404);
    // The first site still has it.
    expect((await serve(new Request(`${origin(first)}${kept.file.url}`))).status).toBe(200);
  });

  it("takes a deleted file off the site at once", async () => {
    await publishSite({ uploads: true });
    const body = await (await upload({})).json<{ file: { id: string; url: string } }>();
    const dropped = await host().fetchThroughFacet(new Request(`https://app.test/drop/${body.file.id}`));
    expect(await dropped.json()).toEqual({ deleted: true });
    expect((await serve(new Request(`${origin()}${body.file.url}`))).status).toBe(404);
    expect(await workspaceRow(body.file.id)).toBeNull();
  });
});
