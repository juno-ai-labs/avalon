import type { Region } from "@rally/contracts/regions";
/**
 * Turning a published directory into a **reactive artifact**: a resource Rally also
 * serves.
 *
 * The document path publishes bytes and stops. A site publishes a *version*:
 * every file goes into the region's payload bucket under a version-immutable
 * key, a manifest describing them becomes the resource's stored content, the
 * artifact is registered beside the resource authority, and the supervisor
 * object is pointed at the new version. Only then is the URL live.
 *
 * **The order is the contract.** Assets, then manifest, then public-hostname
 * reservation, then resource row, then the supervisor's pointer — each step
 * only depends on ones that already committed, so a failure anywhere leaves the
 * artifact serving its *previous* version rather than a version whose bytes a
 * viewer cannot read. The reverse order would put a pointer in front of assets
 * that might never land, and moving the resource before hostname reservation
 * would make an equal-content retry return the previous registry version.
 *
 * See `docs/reactive-web-artifacts.md`.
 */
import {
  ARTIFACT_MAX_ASSET_COUNT,
  ArtifactHostnameStubSchema,
  ArtifactManifestSchema,
  SITE_MANIFEST_MIME_TYPE,
  artifactAssetKey,
  artifactBlobKey,
  artifactManifestKey,
  asArtifactId,
  asWorkspaceId,
  type ArtifactManifest,
  type ArtifactMode,
  type ArtifactHostnameStub,
} from "@rally/contracts";
import { newId, nowIso } from "@rally/db";

import type { Env } from "../../env";
import { artifactHostDOName, workspaceDOName } from "../../durable-objects/names";
import { sha256Hex } from "../../lib/crypto";
import { durableObjectStubForArtifact, durableObjectStubForWorkspace, workspacePlacementAffinity } from "../../lib/durable-object-namespace";
import { ensureArtifactHostname } from "../artifact-hostname";
import { assetContentType } from "./site-publish";
import { prepareSocialPreview } from "./site-social-preview";
import { TerminalToolError } from "./tools";
import { diagnosticErrorCode, logWarn, type LogEnv } from "../../observability/logger";
import { zodDiagnosticCode } from "@rally/contracts/zod-diagnostics";

/** A file whose bytes this publish holds. */
export interface ReadSiteFile {
  path: string;
  bytes: Uint8Array;
  sha256: string;
}

/**
 * A file this artifact's live version already holds as a blob, so nothing is
 * written for it. Only `liveSiteFiles` decides this, and only with blobs on
 * and a blob-stored live version; nothing deletes a blob.
 */
export interface StoredSiteFile {
  path: string;
  sha256: string;
  sizeBytes: number;
  /** The artifact whose blobs hold it; nothing is written only when that is this one. */
  storedIn: string;
}

/** A file streamed from the sandbox into its blob; R2 checks it against `sha256`. */
export interface StreamedSiteFile {
  path: string;
  sha256: string;
  sizeBytes: number;
  open(): Promise<ReadableStream<Uint8Array>>;
}

export type SitePublishFile = ReadSiteFile | StoredSiteFile | StreamedSiteFile;

export function siteFileSize(file: SitePublishFile): number {
  return "bytes" in file ? file.bytes.byteLength : file.sizeBytes;
}

export interface SitePublishInput {
  workspaceId: string;
  workstreamId: string;
  region: Region;
  /** The artifact this path already published as, or `null` for the first one. */
  artifactId: string | null;
  resourceId: string;
  version: number;
  mode: ArtifactMode;
  stateful: boolean;
  /** The module defines `onUpload` (`declaresUploadHook`); recorded as the manifest's `uploads`. */
  uploads?: boolean | undefined;
  files: readonly SitePublishFile[];
  /** Human-readable fallback when the page did not author a title. */
  fallbackTitle: string;
  serverModuleSha256: string | null;
}

export interface SitePublishResult {
  artifactId: string;
  manifest: ArtifactManifest;
  manifestBytes: Uint8Array;
  manifestSha256: string;
  manifestRef: string;
}

/**
 * Write one version's bytes, and return the manifest that becomes the
 * resource's content.
 *
 * The server module is written to the bucket like every other file but is
 * **absent from `assets`**, which is what makes a viewer's request for
 * `/index.js` a 404: the serving Worker resolves requests against `assets` and
 * nothing else. No secret can be in the module — the sandbox guarantees that —
 * but serving a site's own source to its viewers is surface nobody asked for,
 * and the import tool is how the model reads it back.
 */
export async function writeArtifactVersion(
  env: Pick<Env, "PAYLOADS" | "ARTIFACT_BLOB_STORE"> & Partial<LogEnv>,
  input: SitePublishInput,
): Promise<SitePublishResult> {
  const artifactId = input.artifactId ?? newId();
  // `ARTIFACT_BLOB_STORE` is an off switch for blob writes: unset, a version is
  // written as before, every file under its own prefix. Readers follow each
  // manifest's `assetStore`, so blob versions already written keep serving.
  const blobs = env.ARTIFACT_BLOB_STORE === "on";
  const serverEntry = input.mode === "active" ? "index.js" : null;
  // The preview reads `index.html` and the image it names, which the runtime
  // never carries (`socialPreviewSourcePaths`).
  const preparedPreview = await prepareSocialPreview(
    input.files.filter((file): file is ReadSiteFile => "bytes" in file), input.fallbackTitle);
  const storedFiles = preparedPreview.generatedFile
    ? [...input.files, preparedPreview.generatedFile]
    : [...input.files];
  const assets = storedFiles
    .filter((file) => file.path !== serverEntry)
    .map((file) => ({
      path: file.path,
      contentType: assetContentType(file.path),
      sizeBytes: siteFileSize(file),
      sha256: file.sha256,
    }));
  if (assets.length > ARTIFACT_MAX_ASSET_COUNT) {
    throw new TerminalToolError(
      "resource_publish_failed",
      `This site has too many served files to add its generated social preview. Keep the directory below ${ARTIFACT_MAX_ASSET_COUNT} served files and publish it again.`,
      { field: "filePath", reason: "Remove at least one served file, then publish the directory again." },
    );
  }
  const manifest: ArtifactManifest = {
    version: 1,
    artifactId: asArtifactId(artifactId),
    artifactVersion: input.version,
    mode: input.mode,
    stateful: input.stateful,
    ...(input.uploads ? { uploads: true as const } : {}),
    serverModuleSha256: input.serverModuleSha256,
    assets,
    socialPreview: preparedPreview.socialPreview,
    totalBytes: storedFiles.reduce((total, file) => total + siteFileSize(file), 0),
    publishedAt: nowIso(),
    ...(blobs ? { assetStore: "blobs" as const } : {}),
  };

  try {
    // Cloudflare permits six outgoing connections awaiting response headers per
    // top-level invocation, including R2; a seventh queues. This uses six whole
    // upload jobs as a conservative per-invocation worker budget, not as a
    // claim about the header-phase limit or an account-wide transfer cap.
    // Transcribed 2026-09-12:
    // https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections
    const simultaneousConnections = 6;
    // With blobs, one write per digest: two paths with the same bytes share one.
    // A file whose bytes are in hand wins over one that would stream them.
    const files = (blobs
      ? [...new Map([...storedFiles].sort((a, b) => Number("bytes" in a) - Number("bytes" in b)).map((file) => [file.sha256, file])).values()]
      : storedFiles).values();
    let uploadFailed = false;
    const uploads = Array.from({ length: Math.min(storedFiles.length, simultaneousConnections) }, async () => {
      for (const file of files) {
        // A failed version will never publish, so drain writes already begun
        // by sibling workers but do not start another asset after a failure.
        if (uploadFailed) return;
        try {
          if ("storedIn" in file) {
            if (file.storedIn === artifactId) continue;
            throw new Error("site_file_stored_in_another_artifact");
          }
          const key = blobs ? artifactBlobKey(artifactId, file.sha256) : artifactAssetKey(artifactId, input.version, file.path);
          const body = "bytes" in file ? file.bytes
            // An empty file has nothing to stream.
            : file.sizeBytes === 0 ? new Uint8Array()
              // Anything else streams from the sandbox: one connection per lane.
              : lengthKnown(await file.open(), file.sizeBytes);
          await env.PAYLOADS.put(key, body, {
            // A blob is shared by paths and versions, so its stored type is
            // only a default: every reader serves the manifest entry's type.
            httpMetadata: { contentType: assetContentType(file.path) },
            customMetadata: { source: "artifact", artifactId },
            sha256: file.sha256,
          });
        } catch (error) {
          uploadFailed = true;
          // R2 rejects with a failed source's own error, so a download that
          // breaks partway is named for itself, not as a changed file.
          throw siteFileStoreFailure(env, error, file, artifactId);
        }
      }
    });
    // Drain every writer even on failure: no upload outlives this attempt, and
    // the manifest cannot make a version visible until all its assets exist.
    const results = await Promise.allSettled(uploads);
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  } catch (error) {
    if (error instanceof TerminalToolError) throw error;
    throw siteFileStoreFailure(env, error, null, artifactId);
  }

  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const manifestRef = artifactManifestKey(artifactId, input.version);
  try {
    await env.PAYLOADS.put(manifestRef, manifestBytes, {
      httpMetadata: { contentType: SITE_MANIFEST_MIME_TYPE },
      customMetadata: { source: "artifact", artifactId, version: String(input.version) },
    });
  } catch {
    throw new TerminalToolError(
      "resource_publish_failed",
      "The site's manifest could not be stored. Retry publish_resource with the same directory.",
      { reason: "Retry the same publish_resource call." },
    );
  }

  return {
    artifactId,
    manifest,
    manifestBytes,
    manifestSha256: await sha256Hex(manifestBytes),
    manifestRef,
  };
}

/** R2 accepts a stream only when its length is known. */
function lengthKnown(body: ReadableStream<Uint8Array>, sizeBytes: number): ReadableStream {
  const { readable, writable } = new FixedLengthStream(sizeBytes);
  void body.pipeTo(writable).catch(() => undefined);
  return readable;
}

/**
 * The refusal for a file that could not be stored, named for its cause and
 * logged. A file whose bytes no longer match its listing (R2's digest check,
 * or a stream shorter or longer than listed) changed after it was listed: the
 * model waits for its producer, as for a file read whole. Anything else keeps
 * the code it arrived with, a provider's or the platform's, so a failure that
 * a retry cannot fix is not reported as one it can. The "changed" match reads
 * R2's and `FixedLengthStream`'s own wording, so a runtime that rewords them
 * turns that case into `resource_publish_failed`; the workerd test catches it.
 */
function siteFileStoreFailure(env: Partial<LogEnv>, error: unknown, file: SitePublishFile | null, artifactId: string): TerminalToolError {
  const message = error instanceof Error ? error.message : "";
  // A file gone from the sandbox (`daytona_file_stream_http_404`) changed too.
  const changed = /checksum you specified did not match|FixedLengthStream did not see all expected bytes|too many bytes through a FixedLengthStream|daytona_file_stream_http_404/u
    .test(message);
  const code = changed ? "site_file_changed_after_listing" : diagnosticErrorCode(error, "site_file_store_failed");
  const extension = file ? /\.([A-Za-z0-9]{1,10})$/u.exec(file.path)?.[1]?.toLowerCase() ?? null : null;
  logWarn(env as LogEnv, "site_file_store_failed", {
    artifact_id: artifactId, code, extension, size_bytes: file ? siteFileSize(file) : null,
    source: file === null ? null : "bytes" in file ? "read" : "storedIn" in file ? "stored" : "streamed",
  });
  return changed
    ? new TerminalToolError(
      "resource_not_ready",
      `${file ? `\`${file.path}\`` : "A file in the directory"} changed or disappeared after Rally listed it. If a command is still writing it, wait for it to finish; then retry the same publish_resource call.`,
      { reason: "Wait for the producer to finish, then retry with the final stable directory.", code },
    )
    : new TerminalToolError(
      "resource_publish_failed",
      `The site's files could not be stored (${code}). Retry the same publish_resource call once. If the same code returns, stop retrying and tell the person the site was not updated, naming the code; it keeps serving its current version.`,
      { reason: "Retry the same publish_resource call once.", code },
    );
}

/**
 * Point the supervisor object at the version whose bytes are now durable.
 *
 * Last, deliberately. Until this returns the artifact serves its previous
 * version; after it returns the new one is what every open resolves to. There
 * is no window where the pointer names bytes that are not there.
 *
 * The placement affinity is read here and passed down because this is the
 * artifact object's **first** lookup — Cloudflare honours a location hint only
 * then, and the serving Worker holds only platform D1—not the regional
 * workspace routing row needed to derive one. Skipping it would mint artifact objects a continent away
 * from the work streams they check visibility against.
 */
export async function pointArtifactAtVersion(
  env: Env,
  input: {
    artifactId: string;
    workspaceId: string;
    workstreamId: string;
    resourceId: string;
    region: Region;
    manifest: ArtifactManifest;
  },
): Promise<{ advanced: boolean }> {
  const affinity = await workspacePlacementAffinity(env, input.workspaceId);
  const host = durableObjectStubForArtifact(
    env,
    env.ARTIFACT_HOSTS,
    artifactHostDOName(env.AVALON_REGION, asArtifactId(input.artifactId)),
    affinity,
  );
  const workspaceId=asWorkspaceId(input.workspaceId);
  const source=await durableObjectStubForWorkspace(env,env.WORKSPACE_DOS,workspaceId,workspaceDOName(env.AVALON_REGION,workspaceId),affinity);
  const delivery=await source.canvasArtifactAccessDelivery({workspaceId,canvasId:input.workstreamId});
  if(!delivery) throw new TerminalToolError('canvas_artifact_policy_missing','This publication has no owning Canvas policy.');
  // Publication is already an ordered, acknowledged operation. Initialize
  // serving access before exposing new bytes; subsequent changes use Queues.
  await host.applyAccessSnapshot(delivery.snapshot);
  return host.recordPublish({
    artifactId: input.artifactId,
    workspaceId: input.workspaceId,
    workstreamId: input.workstreamId,
    resourceId: input.resourceId,
    region: input.region,
    manifest: input.manifest,
  });
}

/**
 * Record the artifact beside the resource authority, or advance its version.
 *
 * A per-workspace index for listing, the revocation fan-out, and cleanup. The
 * shared platform D1 `artifact_hostname_routes` table reserves the public stub; this
 * row records the already-reserved value beside the resource authority.
 *
 * Never backwards: a writer holding an older version than the row (a publish
 * that stalled past a later one, or a retry reconciling from a stale read)
 * changes nothing, and answers `false`. The same version again is admitted,
 * so a retry that re-registers what it already wrote converges.
 */
export async function registerArtifact(
  workspace: D1Database,
  input: {
    artifactId: string;
    hostnameStub: ArtifactHostnameStub;
    workspaceId: string;
    workstreamId: string;
    resourceId: string;
    mode: ArtifactMode;
    stateful: boolean;
    version: number;
    manifestRef: string;
  },
): Promise<boolean> {
  const now = Date.now();
  const written = await workspace.prepare(
    `INSERT INTO artifact_registry (
       artifact_id, workspace_id, workstream_id, resource_id, mode, stateful,
       current_version, manifest_ref, hostname_stub, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(artifact_id) DO UPDATE SET
       mode = excluded.mode,
       stateful = excluded.stateful,
       current_version = excluded.current_version,
       manifest_ref = excluded.manifest_ref,
       hostname_stub = excluded.hostname_stub,
       updated_at = excluded.updated_at
     WHERE excluded.current_version >= artifact_registry.current_version
     RETURNING artifact_id`,
  ).bind(
    input.artifactId,
    input.workspaceId,
    input.workstreamId,
    input.resourceId,
    input.mode,
    input.stateful ? 1 : 0,
    input.version,
    input.manifestRef,
    input.hostnameStub,
    now,
    now,
  ).first<{ artifact_id: string }>();
  // The returned row is the witness: a refused upsert returns none
  // (`docs/durable-object-sqlite.md#mutation-outcomes-use-returned-witnesses`).
  return written?.artifact_id === input.artifactId;
}

/**
 * Take version `from`, or the first free one after it, for this artifact
 * before any of its bytes are written, and answer the version taken.
 *
 * Two publishes of one site that start together read the same registry
 * version and would write the same version's manifest key, so whichever
 * manifest won would name a version the other also thought it wrote. (Before
 * blobs, they also overwrote each other's files; a blob is keyed by its bytes,
 * so two writers of one key write the same thing.) The claim is a create-once R2 object
 * (`If-None-Match: *`, which R2 evaluates atomically with the write, so of
 * two concurrent claims at most one succeeds), and the version's keys are
 * written only by its claimant. Chosen over conditional puts on every asset,
 * which cannot tell this call's own retried upload from a rival's, and over a
 * reservation column, which is a migration for what one object answers: it
 * costs one write per publish and keeps the serving key layout as it is. A
 * claim left by an attempt that failed is skipped, not reused, so versions
 * may have gaps; nothing reads them as contiguous.
 */
export async function claimArtifactVersion(
  env: Pick<Env, "PAYLOADS">,
  input: { artifactId: string; from: number; claimant: string },
): Promise<number> {
  for (let version = input.from; ; version += 1) {
    const claimed = await env.PAYLOADS.put(artifactVersionClaimKey(input.artifactId, version), input.claimant, {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      customMetadata: { source: "artifact", artifactId: input.artifactId, version: String(version) },
    });
    if (claimed) return version;
  }
}

/** Beside the version's manifest and assets, and never served: the host reads only `assets` keys. */
function artifactVersionClaimKey(artifactId: string, version: number): string {
  return `artifact/${artifactId}/v${version}/claim`;
}

/** The artifact a republished path already has, if it has one. */
export async function existingArtifactForResource(
  workspace: D1Database,
  workspaceId: string,
  resourceId: string,
): Promise<{
  artifactId: string;
  version: number;
  mode: ArtifactMode;
  hostnameStub: ArtifactHostnameStub | null;
} | null> {
  const row = await workspace.prepare(
    `SELECT artifact_id, current_version, mode, hostname_stub FROM artifact_registry
      WHERE workspace_id = ? AND resource_id = ?`,
  ).bind(workspaceId, resourceId).first<{
    artifact_id: string;
    current_version: number;
    mode: string;
    hostname_stub: string | null;
  }>();
  if (!row) return null;
  return {
    artifactId: row.artifact_id,
    version: row.current_version,
    mode: row.mode === "active" ? "active" : "static",
    hostnameStub: row.hostname_stub === null
      ? null
      : ArtifactHostnameStubSchema.parse(row.hostname_stub),
  };
}

/**
 * The manifest of the version a resource serves now, or null when it cannot
 * be read: a publish then streams every file it would have found stored.
 */
export async function servedManifest(
  env: Pick<Env, "PAYLOADS"> & Partial<LogEnv>,
  served: { artifactId: string; version: number },
): Promise<ArtifactManifest | null> {
  const stored = await env.PAYLOADS.get(artifactManifestKey(served.artifactId, served.version));
  if (!stored) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(await stored.text()); } catch { parsed = undefined; }
  const manifest = ArtifactManifestSchema.safeParse(parsed);
  if (manifest.success && manifest.data.artifactId === served.artifactId) return manifest.data;
  // Unreadable or another artifact's: every file then streams, which is safe,
  // but the cause is named rather than lost.
  logWarn(env as LogEnv, "site_served_manifest_unreadable", {
    artifact_id: served.artifactId,
    version: served.version,
    code: manifest.success ? "site_manifest_artifact_mismatch" : zodDiagnosticCode(manifest.error, "site_manifest") ?? "site_manifest_invalid",
  });
  return null;
}

/** The artifact a resource already serves, as {@link existingArtifactForResource} answers it. */
export type ServedArtifact = NonNullable<Awaited<ReturnType<typeof existingArtifactForResource>>>;

/**
 * Publish one version of a site, in the one order that is safe.
 *
 * Every publisher of a site calls this: Rally's own publish
 * (`resource-bridge.ts`), a person's (`canvas-publication-service.ts`) and a
 * Canvas seed's (`canvas-seed-service.ts`). They differ in whose bytes these
 * are, who the revision's author is, and what a lost race means to them, and
 * all of that is in `recordResource`, the one step each writes for itself.
 * The order around it is here once, so it cannot drift between them:
 *
 * 1. Claim the version, when the site already serves one.
 * 2. Write the version's files and manifest.
 * 3. Reserve the public hostname.
 * 4. `recordResource`: the caller's insert or swap of the resource row.
 * 5. Register the artifact and point the host at the version
 *    ({@link activateSiteVersion}).
 *
 * `recordResource` answers `false` when another publish moved the row first.
 * Nothing is registered or pointed then: the winner's manifest is the site's,
 * and activating this one would serve a manifest the row does not hold.
 */
export async function publishSiteVersion(env: Env, workspace: D1Database, input: {
  workspaceId: string;
  workstreamId: string;
  resourceId: string;
  /** What the resource serves now, or `null` for its first version. */
  previous: ServedArtifact | null;
  /** The first version's artifact id, for a caller that names its own; minted when absent. */
  artifactId?: string;
  /** Who is taking the next version: the call's own id, so a retry of it is told from a rival. */
  claimant: string;
  mode: ArtifactMode;
  stateful: boolean;
  uploads?: boolean | undefined;
  files: readonly SitePublishFile[];
  fallbackTitle: string;
  serverModuleSha256: string | null;
  recordResource: (version: { written: SitePublishResult; version: number; hostnameStub: ArtifactHostnameStub }) => Promise<boolean>;
}): Promise<{ landed: boolean; written: SitePublishResult; version: number; hostnameStub: ArtifactHostnameStub }> {
  // Reject an ownerless publication before claims, payload writes or resource mutation.
  const workspaceId = asWorkspaceId(input.workspaceId);
  const source = await durableObjectStubForWorkspace(env, env.WORKSPACE_DOS, workspaceId,
    workspaceDOName(env.AVALON_REGION, workspaceId));
  if (!await source.canvasArtifactAccessDelivery({ workspaceId, canvasId: input.workstreamId })) {
    throw new TerminalToolError("canvas_artifact_policy_missing", "Publish the site into a Canvas.");
  }
  const { previous } = input;
  // A republish takes its version before writing a byte of it, so two
  // publishes of one site never write the same version's keys.
  const version = previous
    ? await claimArtifactVersion(env, { artifactId: previous.artifactId, from: previous.version + 1, claimant: input.claimant })
    : 1;
  const written = await writeArtifactVersion(env, {
    workspaceId: input.workspaceId, workstreamId: input.workstreamId, region: env.AVALON_REGION,
    artifactId: previous?.artifactId ?? input.artifactId ?? null, resourceId: input.resourceId, version,
    mode: input.mode, stateful: input.stateful, uploads: input.uploads, files: input.files,
    fallbackTitle: input.fallbackTitle, serverModuleSha256: input.serverModuleSha256,
  });
  // The public origin before the row. If D1 is unavailable after the row
  // moves, a retry sees equal content, and would otherwise answer with the
  // previous version without ever registering or pointing at these bytes.
  const hostnameStub = previous?.hostnameStub ?? await ensureArtifactHostname(env, { artifactId: written.artifactId });
  const landed = await input.recordResource({ written, version, hostnameStub });
  if (landed) {
    await activateSiteVersion(env, workspace, {
      workspaceId: input.workspaceId, workstreamId: input.workstreamId, resourceId: input.resourceId,
      manifest: written.manifest, hostnameStub, registeredVersion: previous?.version ?? null,
    });
  }
  return { landed, written, version, hostnameStub };
}

/**
 * Make a version whose resource row has landed the one the site serves:
 * register it beside the resource, then point the host at it.
 *
 * The last two steps of {@link publishSiteVersion}, and on their own the
 * repair for a publish that stopped between the row and the pointer: a retry
 * with unchanged content, or a resumed seed, calls this with the manifest the
 * row holds. Both writes only move forward, so a stale caller changes
 * nothing. Answers whether either moved.
 */
export async function activateSiteVersion(env: Env, workspace: D1Database, input: {
  workspaceId: string;
  workstreamId: string;
  resourceId: string;
  manifest: ArtifactManifest;
  /** The reserved hostname when the caller holds it; reserved here otherwise, which is idempotent. */
  hostnameStub?: ArtifactHostnameStub | null;
  /** The version the registry holds now, or `null` when it holds none: registering is skipped when it is not behind. */
  registeredVersion: number | null;
}): Promise<{ registered: boolean; advanced: boolean }> {
  const { manifest } = input;
  let registered = false;
  if (input.registeredVersion === null || input.registeredVersion < manifest.artifactVersion) {
    const hostnameStub = input.hostnameStub ?? await ensureArtifactHostname(env, { artifactId: manifest.artifactId });
    registered = await registerArtifact(workspace, {
      artifactId: manifest.artifactId, hostnameStub, workspaceId: input.workspaceId, workstreamId: input.workstreamId,
      resourceId: input.resourceId, mode: manifest.mode, stateful: manifest.stateful, version: manifest.artifactVersion,
      manifestRef: artifactManifestKey(manifest.artifactId, manifest.artifactVersion),
    });
  }
  // Last, and only once every byte it names is durable. Until this returns
  // the site serves its previous version; there is no window where the
  // pointer names bytes a viewer cannot read.
  const pointed = await pointArtifactAtVersion(env, {
    artifactId: manifest.artifactId, workspaceId: input.workspaceId, workstreamId: input.workstreamId,
    resourceId: input.resourceId, region: env.AVALON_REGION, manifest,
  });
  return { registered, advanced: pointed.advanced };
}
