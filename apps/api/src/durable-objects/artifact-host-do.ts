import { ArtifactAccessSnapshotSchema, PublishedArtifactFileSchema, type ArtifactAccessSnapshot, type PublishedArtifactFile } from '@rally/contracts/artifact-access';
import { revocationClosesSession } from "../services/access-revocation";
import { RegionSchema } from "@rally/contracts/regions";
/**
 * One supervisor object per reactive web artifact.
 *
 * It owns the artifact's *serving-side* truth — which version is current, who
 * currently holds a viewer session, and the bounded log of what the model's
 * server module threw — and, for a stateful artifact, it hosts the model's own
 * storage class as a Durable Object **facet** with its own isolated SQLite
 * database.
 *
 * **It remains addressed by artifact UUID, even though the public hostname is
 * short and random.** The serving Worker resolves
 * `Host: <stub><region>.rallyusercontent.com` through the content-free shared
 * platform D1 database, then names this object from the returned UUID. Existing
 * UUID-named objects and their facet databases therefore keep their identity
 * when a public stub is allocated. Everything else the request needs (which
 * work stream, which version, which bucket prefix) comes from this object once
 * it is addressed.
 *
 * Viewer sessions establish identity. Each request is admitted against the
 * latest Canvas audience projected into this object's SQLite:
 *
 * - *Session and membership revocation is a D1 fact*, so it arrives on the
 *   access-revocation queue like every other one. This object joins that
 *   fan-out at the **workspace** hop, because `artifact_registry` lives beside
 *   the resource authority in `WorkspaceDO` and only the object holding a list
 *   can name its children.
 * - Canvas audience snapshots arrive through the same Queue. Ordinary content
 *   requests read only local policy and identity, without polling the source.
 *
 * See `docs/reactive-web-artifacts.md`.
 */
import {
  ARTIFACT_FILES_PATH,
  ArtifactManifestSchema,
  ArtifactSidekickAddressSchema,
  ArtifactUploadDecisionSchema,
  DEFAULT_MAX_ATTACHMENT_BYTES,
  asWorkspaceId,
  artifactFileUrl,
  manifestServerModuleKey,
  artifactIsolateId,
  type ArtifactManifest,
  type ArtifactSiteFile,
  type ArtifactUploadDecision,
} from "@rally/contracts";
import { zodDiagnosticCode } from "@rally/contracts/zod-diagnostics";
import { z } from "zod";

import type { Env } from "../env";
import { numericEnv } from "../env";
import {
  assertDurableObjectJurisdiction,
  durableObjectStubForWorkspace,
} from "../lib/durable-object-namespace";
import { contentDisposition } from "../lib/content-disposition";
import { truncateUtf16Safe } from "../lib/text";
import { sniffMediaContainerMime, verifyAttachmentMimeType } from "../services/attachment-mime-verification";
import { ApiError } from "../lib/api-error";
import { readBoundedRequestBytes } from "../lib/bounded-request-body";
import { putStagedResourceObject, releaseStagedResourceObject } from "../services/resource-object-cleanup";
import { withWorkspaceRuntimeDatabase } from "../services/workspace-runtime-database";
import type { UploadedFileEntry } from "../artifacts/uploaded-files";
import { workspaceDOName } from "./names";
import { parseRpcInput } from "../lib/rpc-input";
import { sha256Hex } from "../lib/crypto";
import { uuidV7 } from "../lib/uuid-v7";
import {
  FACET_HOST_CLASS,
  FACET_HOST_MODULE,
  FACET_HOST_MODULE_SOURCE,
  FACET_HOST_REVISION,
  FACET_NAME,
} from "../artifacts/facet-host";
import { ARTIFACT_COMPATIBILITY_DATE, ASSET_SHIM_MODULE, ASSET_SHIM_SOURCE } from "../artifacts/asset-shim";
import {
  admitDataWriteStatement,
  admitReadOnlyStatement,
  admitTableName,
  quoteIdentifier,
  VIEWER_COLUMN,
  viewerOf,
  viewerTables,
  type ArtifactRowScope,
  type ArtifactSchema,
} from "../artifacts/read-only-sql";
import {
  SocketAccessRevocationSchema,
  type SocketAccessRevocation,
} from "../services/access-revocation";
import { InternallyInspectableDurableObject } from "./internally-inspectable-durable-object";
import { type DurableObjectMigrationPlan } from "./migratable-durable-object";
import {
  applyDurableObjectSqliteMigrations,
  type DurableObjectSqliteMigration,
} from "./sqlite-migrations";

const MIGRATION_COMPONENT = "artifact_host";

// Migration 1 retains the former per-session visibility columns. Migration 4
// separates session identity from the current local audience. Keep this outside the published SQL:
// migration statement bytes, including SQL comments, are immutable receipts.
export const ARTIFACT_HOST_SCHEMA_MIGRATIONS: readonly DurableObjectSqliteMigration[] = [{
  version: 1,
  description: "artifact serving state, viewer sessions, and the error log",
  statements: [
    // One row. The object *is* the artifact, so its identity is a singleton
    // rather than a keyed table — and a second row would mean this object was
    // addressed by two artifacts, which the UUID label makes impossible.
    `CREATE TABLE artifact_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      artifact_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      workstream_id TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      region TEXT NOT NULL CHECK (region IN ('global', 'eu')),
      current_version INTEGER NOT NULL CHECK (current_version > 0),
      mode TEXT NOT NULL CHECK (mode IN ('static', 'active')),
      stateful INTEGER NOT NULL CHECK (stateful IN (0, 1)),
      manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
      updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
    ) STRICT`,
    // The cookie value is never stored, only its digest: this database is a
    // credential store otherwise, and a dump of it would be a set of live
    // sessions. `code_sha256` is the single-use open code, cleared the moment
    // it is redeemed so a replay finds nothing to redeem.
    `CREATE TABLE viewer_sessions (
      session_sha256 TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      app_session_id TEXT,
      display_name TEXT NOT NULL,
      issued_at INTEGER NOT NULL CHECK (issued_at >= 0),
      expires_at INTEGER NOT NULL CHECK (expires_at > 0),
      code_sha256 TEXT UNIQUE,
      code_expires_at INTEGER,
      redeemed_at INTEGER,
      -- When this principal's work-stream visibility was last confirmed
      -- against WorkstreamDO, and what the answer was. Cached for a bounded
      -- interval rather than asked per request: a live artifact must not put
      -- a Durable Object hop in front of every asset byte.
      visibility_checked_at INTEGER,
      visible INTEGER NOT NULL DEFAULT 0 CHECK (visible IN (0, 1))
    ) STRICT`,
    `CREATE INDEX viewer_sessions_principal_idx ON viewer_sessions(user_id, session_sha256)`,
    `CREATE INDEX viewer_sessions_expiry_idx ON viewer_sessions(expires_at)`,
    // A bounded ring. The model's server module throws where a participant can
    // see it and nowhere else, so this is what turns "the page is broken" into
    // something pasteable back into chat.
    `CREATE TABLE error_log (
      entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
      occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
      artifact_version INTEGER NOT NULL CHECK (artifact_version > 0),
      request_path TEXT NOT NULL,
      message TEXT NOT NULL,
      stack TEXT
    ) STRICT`,
    `CREATE INDEX error_log_recent_idx ON error_log(occurred_at DESC, entry_id DESC)`,
  ],
}, { version: 2, description: "allow configured deployment identifiers", statements: [
  "PRAGMA defer_foreign_keys = ON",
  "CREATE TABLE \"_region_copy_artifact_state\" AS SELECT * FROM \"artifact_state\"",
  "DELETE FROM \"artifact_state\"",
  "DROP TABLE \"artifact_state\"",
  "CREATE TABLE artifact_state (\n      id INTEGER PRIMARY KEY CHECK (id = 1),\n      artifact_id TEXT NOT NULL,\n      workspace_id TEXT NOT NULL,\n      workstream_id TEXT NOT NULL,\n      resource_id TEXT NOT NULL,\n      region TEXT NOT NULL,\n      current_version INTEGER NOT NULL CHECK (current_version > 0),\n      mode TEXT NOT NULL CHECK (mode IN ('static', 'active')),\n      stateful INTEGER NOT NULL CHECK (stateful IN (0, 1)),\n      manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),\n      updated_at INTEGER NOT NULL CHECK (updated_at >= 0)\n    ) STRICT",
  "INSERT INTO \"artifact_state\" SELECT * FROM \"_region_copy_artifact_state\"",
  "DROP TABLE \"_region_copy_artifact_state\"",
  "PRAGMA defer_foreign_keys = OFF"
]
}, { version: 3, description: "retain Canvas archive authority at the artifact serving boundary", statements: [
  `CREATE TABLE archived_canvases (workspace_id TEXT NOT NULL, canvas_id TEXT NOT NULL,
     PRIMARY KEY (workspace_id, canvas_id)) STRICT`,
]
}, { version: 4, description: 'local Canvas artifact access and generic published files', statements: [
  `CREATE TABLE artifact_access(id INTEGER PRIMARY KEY CHECK(id=1), workspace_id TEXT NOT NULL, canvas_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0), snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json))) STRICT`,
  `CREATE TABLE published_file(id INTEGER PRIMARY KEY CHECK(id=1), workspace_id TEXT NOT NULL, canvas_id TEXT NOT NULL,
    publication_json TEXT NOT NULL CHECK(json_valid(publication_json))) STRICT`,
  `ALTER TABLE viewer_sessions ADD COLUMN membership_incarnation TEXT`,
  // Only hosts already holding a publication at upgrade retain the old public
  // reach. Fresh hosts have no row and still require a source snapshot.
  `INSERT INTO artifact_access(id,workspace_id,canvas_id,revision,snapshot_json)
    SELECT 1,workspace_id,workstream_id,1,json_object('workspaceId',workspace_id,'canvasId',workstream_id,
      'revision',1,'public',json('true'),'archived',json('false'),'users',json('[]')) FROM artifact_state`,
]}, { version: 5, description: "files a site kept from its viewers' uploads", statements: [
  // The host's index of the uploads it owns, written when the site's hook
  // keeps one. The canonical row and the bytes are the Workspace's; this is
  // what serving reads, so showing a file never leaves this object.
  //
  // `upload_id` and `answer_json` are a page's `uploadId` and the 201 it was
  // sent, so a retry of a kept upload gets the same answer without the hook
  // running again. Only a kept file is recorded, on its own row, so the
  // record goes when the file does and nothing else needs pruning; a decline
  // or a failure may be tried again.
  `CREATE TABLE uploaded_files(id TEXT PRIMARY KEY, storage_key TEXT NOT NULL, type TEXT NOT NULL,
    name TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0), served INTEGER NOT NULL CHECK(served IN (0,1)),
    upload_id TEXT, answer_json TEXT NOT NULL CHECK(json_valid(answer_json)), created_at INTEGER NOT NULL) STRICT`,
  `CREATE UNIQUE INDEX uploaded_files_upload_id ON uploaded_files(upload_id) WHERE upload_id IS NOT NULL`,
]}];

/**
 * How long a viewer session lives from its last open.
 *
 * **The shape, not just the number, is the artifact platform's sleep
 * guarantee.** Nothing about an artifact executes without a viewer request, so
 * compute per open is bounded by the request-rate ceiling times this lifetime.
 * The lifetime therefore renews only when a person opens the page (a top-level
 * navigation they or their app started, see the serving Worker), never on the
 * page's own requests or navigations: renewal on use would let an abandoned-but-visible page
 * poll forever.
 *
 * One year is a team-set value, not an author's guess. It replaced a fixed
 * twenty-four hours (2026-11-15) because the mobile app keeps pinned artifacts
 * loaded and every expiry forced a visible re-open through the app's API. The
 * accepted cost: an abandoned page may poll for up to a year after it was last
 * opened, where it used to stop after a day.
 */
export const VIEWER_SESSION_LIFETIME_MS = 365 * 24 * 60 * 60 * 1_000;

/**
 * How long an unredeemed open code stays redeemable.
 *
 * Short because it has exactly one job: survive the hop from the API's `open`
 * response to the bootstrap page's `POST`. It is not a defensive bound on abuse
 * — single-use redemption is that — so it is transcribed from the round trip it
 * covers rather than handed back as an open limit.
 */
export const ARTIFACT_OPEN_CODE_LIFETIME_MS = 60_000;

/**
 * How many error entries the ring keeps.
 *
 * A display bound rather than a defensive one: the rail shows a list a person
 * reads, and a page that throws on every request would otherwise fill this
 * object's storage with copies of one stack trace.
 */
const ERROR_LOG_ENTRIES = 50;


/**
 * The Rally-authored methods the facet answers, which the model's class never
 * defined and cannot reach.
 *
 * Branded as a Durable Object so `ctx.facets.get<T>()` returns a typed stub
 * rather than something a cast has to rescue. The class this describes is
 * authored as source in `artifacts/facet-host.ts` and compiled into the
 * artifact's own isolate, so there is no TypeScript class to point at — this
 * interface is the contract between the two sides, and it is the only place
 * either can be changed without the other noticing.
 */
interface ArtifactFacetHost extends Rpc.DurableObjectBranded {
  rallyDescribe(): Promise<{
    tables: { name: string; columns: { name: string; type: string }[]; rowCount: number }[];
  }>;
  rallyTableNames(): Promise<string[]>;
  rallySchema(): Promise<ArtifactSchema>;
  rallyQuery(sql: string, params: (string | number | null)[], maxRows: number): Promise<{
    columns: string[];
    rows: ArtifactRow[];
    rowCount: number;
    truncated: boolean;
  }>;
  rallyPage(quotedTable: string, offset: number, limit: number): Promise<{
    rows: ArtifactRow[];
  }>;
  rallyWrite(sql: string, params: (string | number | null)[], maxRows: number): Promise<
    | { ok: true; rowsWritten: number; columns: string[]; rows: ArtifactRow[]; truncated: boolean }
    | { ok: false; detail: string }
  >;
  /** The site's own `onUpload`, unvalidated: the supervisor parses what it returns. */
  rallyUpload(file: ArtifactSiteFile, fields: Record<string, string>, request: Request, uploadId: string | null): Promise<unknown>;
}

/**
 * What `POST /__rally/files` answers. The body crosses the RPC already
 * serialized: the hook's `reply` is whatever the site returned, and only its
 * JSON form is part of the contract.
 */
export type ArtifactUploadAnswer = { status: number; json: string };

function uploadAnswer(status: number, body: Record<string, unknown>): ArtifactUploadAnswer {
  return { status, json: JSON.stringify(body) };
}

/**
 * A 256-bit random token, hex-encoded.
 *
 * `getRandomValues` rather than a UUID of either kind, because these are
 * **secrets rather than identities**: the open code and the viewer session
 * cookie are bearer values, and the repository's identity rule points at
 * `uuidV7`, which is deliberately time-ordered and therefore partly guessable
 * from when it was minted. Neither of these is ever a key anything is looked up
 * by in a way a person reads — only their digests are stored — so nothing is
 * lost by using the primitive built for unpredictability.
 */
function randomSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const ARTIFACT_STATE_ROW = z.object({
  artifact_id: z.string(),
  workspace_id: z.string(),
  workstream_id: z.string(),
  resource_id: z.string(),
  region: RegionSchema,
  current_version: z.number().int().positive(),
  mode: z.enum(["static", "active"]),
  stateful: z.number().int(),
  manifest_json: z.string(),
});

export const ArtifactPublishSchema = z.strictObject({
  artifactId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  workstreamId: z.string().uuid(),
  resourceId: z.string().uuid(),
  region: RegionSchema,
  manifest: ArtifactManifestSchema,
});
export type ArtifactPublish = z.infer<typeof ArtifactPublishSchema>;

export const ArtifactOpenRequestSchema = z.strictObject({
  userId: z.string().uuid(),
  appSessionId: z.string().min(1).max(200).nullable(),
  displayName: z.string().max(300),
  membershipIncarnation: z.string().min(1).optional(),
});

/**
 * A read's outcome, refusals included.
 *
 * Discriminated rather than thrown for the reason `agent-tools.md` separates
 * the two: a caller-supplied statement that is not a read is a normal domain
 * outcome the model repairs from, while an exception is Rally's own fault, and
 * collapsing them makes both harder to find.
 */
/**
 * One row as it crosses the RPC boundary.
 *
 * Narrow on purpose: `unknown` is not in the runtime's serializable set, so a
 * row typed that way maps to `never` on the stub and the compiler stops being
 * able to say anything useful about it. SQLite's own value domain is exactly
 * these five, so nothing is lost by naming them.
 */
export type ArtifactRow = Record<string, string | number | boolean | null | ArrayBuffer>;

export type ArtifactQueryResult =
  | { ok: true; columns: string[]; rows: ArtifactRow[]; rowCount: number; truncated: boolean }
  | { ok: false; reason: "no_artifact_data" }
  | { ok: false; reason: "sql_refused" | "private_rows"; detail: string };

/**
 * A row write's outcome, refusals included, discriminated for the reason a
 * read's is. `sql_failed` is the site's own database refusing the statement
 * (a missing table, a constraint), in SQLite's words; nothing was written.
 * `rowsWritten` is the engine's physical counter, not a count of logical rows.
 */
export type ArtifactWriteResult =
  | { ok: true; rowsWritten: number; columns: string[]; rows: ArtifactRow[]; truncated: boolean }
  | { ok: false; reason: "no_artifact_data" }
  | { ok: false; reason: "canvas_archived" }
  | { ok: false; reason: "sql_refused" | "private_rows" | "sql_failed"; detail: string };

export type ArtifactPageResult =
  | { ok: true; rows: ArtifactRow[] }
  | { ok: false; reason: "no_artifact_data" }
  | { ok: false; reason: "table_refused"; detail: string };

type ArtifactAdmissionIdentity = {viewerId:string|null;viewerName:string|null;editor:boolean;revision:number;
  /** Set when this request was an open that renewed the viewer's session; the cookie must follow. */
  sessionExpiresAt?:number};
export type ArtifactRequestAdmission = {allowed:false;status:401|403|404|503}
  | ({allowed:true;kind:'site';workspaceId:string;version:number;mode:'static'|'active';stateful:boolean;manifest:ArtifactManifest;
      /** Present when the request asked for one: the served upload, or `null` when there is none to serve. */
      uploadedFile?:UploadedFileEntry|null} & ArtifactAdmissionIdentity)
  | ({allowed:true;kind:'file';file:PublishedArtifactFile} & ArtifactAdmissionIdentity);

export interface ArtifactSessionCheck {
  ok: boolean;
  /** Why a request was refused, for the serving Worker's response choice. */
  reason?: "no_session" | "expired";
  workspaceId?: string;
  viewerId?: string;
  viewerName?: string;
  version?: number;
  mode?: "static" | "active";
  stateful?: boolean;
  manifest?: ArtifactManifest;
}

/**
 * Inspectable rather than merely migratable, which is the one thing about this
 * declaration that is not obvious. The base above `MigratableDurableObject`
 * adds `runInspectionSql`, the unrestricted operator SQL RPC the engineering
 * MCP reaches through the private regional bridge — this object is not a
 * scheduled authority, so it does not pick the RPC up from the scheduler the
 * way WorkspaceDO and its siblings do, and inheriting it is deliberate.
 * `docs/engineering-mcp.md` owns what that RPC admits; it reaches this
 * supervisor's own database and never the facet's.
 */
export class ArtifactHostDO extends InternallyInspectableDurableObject<Env> {
  private readonly state: DurableObjectState;
  private readonly initialized: Promise<void>;
  /**
   * What code the facet is believed to be running, in memory only.
   *
   * Cold after hibernation, which is exactly why the abort below is defensive:
   * `facets.abort` on a facet that is not running is a no-op, so aborting when
   * this cannot be confirmed costs nothing and assuming costs a stale class
   * serving live requests.
   */
  private facetVersion: number | null = null;
  /**
   * The `uploadId`s whose first attempt is running, in memory only. A retry
   * that arrives meanwhile answers 409. Memory rather than a row on purpose:
   * an attempt cut short by an eviction leaves nothing that would refuse its
   * retry, and nothing to expire.
   */
  private uploadsInFlight = new Set<string>();
  /**
   * The file ids whose `onUpload` hook is running, in memory only. The file
   * has no index entry until the hook keeps it, so `FILES.get` on one of these
   * answers 409 rather than a 404 that reads as "no such file".
   */
  private uploadsAwaitingDecision = new Set<string>();
  private cachedAccess: ArtifactAccessSnapshot | null = null;
  private accessReaders = new Map<
    string,
    ArtifactAccessSnapshot["users"][number]
  >();

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    assertDurableObjectJurisdiction(state.id, env.AVALON_REGION, env.APP_ENV);
    this.state = state;
    this.initialized = this.initializeDurableObject(async () => {
      await this.applyMigrations(() =>
        applyDurableObjectSqliteMigrations({
          storage: state.storage,
          migrations: ARTIFACT_HOST_SCHEMA_MIGRATIONS,
          component: MIGRATION_COMPONENT,
          workerVersionId: env.APP_VERSION ?? "unknown",
        }),
      );
    });
  }

  protected override migrationPlan(): DurableObjectMigrationPlan {
    return {
      component: MIGRATION_COMPONENT,
      className: "ArtifactHostDO",
      migrations: ARTIFACT_HOST_SCHEMA_MIGRATIONS,
    };
  }

  protected override migrationsReady(): Promise<void> {
    return this.initialized;
  }

  /**
   * Record a publish, and point the artifact at it.
   *
   * Called from the publish path once the version's bytes are durable in the
   * bucket, so the pointer never names a manifest a viewer cannot read. The
   * facet is *not* restarted here: it is aborted lazily on the next request
   * that observes a version it cannot confirm, which is the reference
   * platform's own update lifecycle and avoids waking a facet nobody is using.
   *
   * Never backwards: a publish older than the version already served (one
   * that stalled past a later publish, or a retry reconciling from a stale
   * read) changes nothing. The same version again is admitted, so a retry
   * converges. `advanced` says whether this call moved what is served.
   */
  /** WorkspaceDO's durable archive fan-out; a late first publish cannot erase it. */
  async archiveCanvas(input: {
    workspaceId: string;
    canvasId: string;
  }): Promise<void> {
    await this.initialized;
    const request = parseRpcInput(
      z.strictObject({
        workspaceId: z.string().uuid(),
        canvasId: z.string().uuid(),
      }),
      input,
      "canvas_archive_artifact",
    );
    this.state.storage.transactionSync(() => {
      const state = this.stateRow();
      if (
        state &&
        (state.workspace_id !== request.workspaceId ||
          state.workstream_id !== request.canvasId)
      ) {
        throw new Error("canvas_archive_artifact_identity_mismatch");
      }
      this.state.storage.sql.exec(
        `INSERT OR IGNORE INTO archived_canvases VALUES (?, ?)`,
        request.workspaceId,
        request.canvasId,
      );
      this.state.storage.sql.exec(`DELETE FROM viewer_sessions`);
    });
  }

  private canvasArchived(): boolean {
    return (
      this.state.storage.sql
        .exec(`SELECT 1 FROM archived_canvases LIMIT 1`)
        .toArray().length > 0
    );
  }

  async recordPublish(
    publish: ArtifactPublish,
  ): Promise<{ advanced: boolean }> {
    await this.initialized;
    const input = ArtifactPublishSchema.parse(publish);
    const access = this.accessSnapshot();
    if (
      access &&
      (access.workspaceId !== input.workspaceId ||
        access.canvasId !== input.workstreamId)
    )
      throw new Error("artifact_publish_owner_mismatch");
    if (this.canvasArchived()) throw new Error("canvas_archived");
    const now = Date.now();
    // One synchronous event: nothing interleaves between this read and the
    // fenced upsert below.
    const before =
      this.state.storage.sql
        .exec<{
          current_version: number;
        }>("SELECT current_version FROM artifact_state WHERE id = 1")
        .toArray()[0]?.current_version ?? null;
    const written = this.state.storage.sql
      .exec<{ current_version: number }>(
        `INSERT INTO artifact_state (
         id, artifact_id, workspace_id, workstream_id, resource_id, region,
         current_version, mode, stateful, manifest_json, updated_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         current_version = excluded.current_version,
         mode = excluded.mode,
         stateful = excluded.stateful,
         manifest_json = excluded.manifest_json,
         resource_id = excluded.resource_id,
         updated_at = excluded.updated_at
       WHERE excluded.current_version >= artifact_state.current_version
       RETURNING current_version`,
        input.artifactId,
        input.workspaceId,
        input.workstreamId,
        input.resourceId,
        input.region,
        input.manifest.artifactVersion,
        input.manifest.mode,
        input.manifest.stateful ? 1 : 0,
        JSON.stringify(input.manifest),
        now,
      )
      .toArray()[0];
    if (!written) return { advanced: false };
    // In-memory only, and deliberately pessimistic: the next request aborts
    // and reloads rather than trusting that this process is the one that will
    // serve it.
    this.facetVersion = null;
    return { advanced: before === null || before < written.current_version };
  }

  /**
   * Mint a single-use open code for one authorized viewer.
   *
   * The code never travels in a request URL — the caller hands it to the
   * bootstrap page in a fragment, which `POST`s it in a body. What is stored
   * here is its digest, so this database holds no redeemable secret.
   */
  async openForViewer(
    request: z.infer<typeof ArtifactOpenRequestSchema>,
  ): Promise<{ code: string }> {
    await this.initialized;
    const input = ArtifactOpenRequestSchema.parse(request);
    const code = randomSecret();
    const now = Date.now();
    this.pruneExpired(now);
    const pendingDigest = await sha256Hex(
      new TextEncoder().encode(`pending:${code}`),
    );
    const codeDigest = await sha256Hex(new TextEncoder().encode(code));
    if (this.canvasArchived()) throw new Error("canvas_archived");
    this.state.storage.sql.exec(
      `INSERT INTO viewer_sessions (
         session_sha256, user_id, app_session_id, display_name,
         issued_at, expires_at, code_sha256, code_expires_at, visibility_checked_at, visible, membership_incarnation
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      // The session digest is a placeholder until redemption swaps in the
      // cookie's own digest; the primary key needs a value now and this row is
      // unreachable without the code.
      pendingDigest,
      input.userId,
      input.appSessionId,
      input.displayName,
      now,
      now + VIEWER_SESSION_LIFETIME_MS,
      codeDigest,
      now + ARTIFACT_OPEN_CODE_LIFETIME_MS,
      now,
      input.membershipIncarnation ??
        this.accessSnapshot()?.users.find(
          (person) => person.userId === input.userId,
        )?.incarnation ??
        null,
    );
    return { code };
  }

  /**
   * Consume an open code and return the cookie value it becomes.
   *
   * Single-use: the code digest is cleared in the same statement that reads it,
   * so a replay finds nothing. That bounds replay but is deliberately *not*
   * what keeps the code out of a log — nothing here can do that, which is why
   * the code travels in a fragment and a request body rather than a URL.
   */
  async redeemCode(
    code: string,
  ): Promise<{ session: string; expiresAt: number } | null> {
    await this.initialized;
    const now = Date.now();
    const digest = await sha256Hex(new TextEncoder().encode(code));
    const session = randomSecret();
    const sessionDigest = await sha256Hex(new TextEncoder().encode(session));
    const redeemed = this.state.storage.sql
      .exec<{ expires_at: number }>(
        `UPDATE viewer_sessions
          SET session_sha256 = ?, code_sha256 = NULL, code_expires_at = NULL, redeemed_at = ?
        WHERE code_sha256 = ? AND code_expires_at > ? AND expires_at > ?
      RETURNING expires_at`,
        sessionDigest,
        now,
        digest,
        now,
        now,
      )
      .toArray();
    const row = redeemed[0];
    return row ? { session, expiresAt: row.expires_at } : null;
  }

  /**
   * Admit or refuse one artifact request, and say who is making it.
   *
   * Internal session inspection for diagnostics and lifecycle tests. This does
   * not authorize content; serving always uses admitRequest and current policy.
   */
  async checkSession(sessionValue: string): Promise<ArtifactSessionCheck> {
    await this.initialized;
    const state = this.stateRow();
    if (!state) return { ok: false, reason: "no_session" };
    const now = Date.now();
    const digest = await sha256Hex(new TextEncoder().encode(sessionValue));
    const rows = this.state.storage.sql
      .exec<{
        user_id: string;
        display_name: string;
        expires_at: number;
      }>(
        `SELECT user_id, display_name, expires_at
         FROM viewer_sessions WHERE session_sha256 = ? AND redeemed_at IS NOT NULL`,
        digest,
      )
      .toArray();
    const row = rows[0];
    if (!row) return { ok: false, reason: "no_session" };
    if (row.expires_at <= now) {
      this.state.storage.sql.exec(
        `DELETE FROM viewer_sessions WHERE session_sha256 = ?`,
        digest,
      );
      return { ok: false, reason: "expired" };
    }
    return {
      ok: true,
      workspaceId: state.workspace_id,
      viewerId: row.user_id,
      viewerName: row.display_name,
      version: state.current_version,
      mode: state.mode,
      stateful: state.stateful === 1,
      manifest: ArtifactManifestSchema.parse(JSON.parse(state.manifest_json)),
    };
  }

  private accessSnapshot(): ArtifactAccessSnapshot | null {
    const current = this.state.storage.sql
      .exec<{
        revision: number;
      }>("SELECT revision FROM artifact_access WHERE id=1")
      .toArray()[0];
    if (!current) return null;
    if (this.cachedAccess?.revision !== current.revision) {
      const row = this.state.storage.sql
        .exec<{
          snapshot_json: string;
        }>("SELECT snapshot_json FROM artifact_access WHERE id=1")
        .one();
      // Decode once per persisted revision, never once per asset request.
      this.cachedAccess = JSON.parse(
        row.snapshot_json,
      ) as ArtifactAccessSnapshot;
      this.accessReaders = new Map(
        this.cachedAccess.users.map((person) => [person.userId, person]),
      );
    }
    return this.cachedAccess;
  }

  /** Complete snapshots are replaceable, monotonic and bound to one immutable owner. */
  async applyAccessSnapshot(
    input: ArtifactAccessSnapshot,
  ): Promise<{ applied: boolean }> {
    await this.initialized;
    const snapshot = parseRpcInput(
      ArtifactAccessSnapshotSchema,
      input,
      "artifact_access_snapshot",
    );
    const prior = this.accessSnapshot();
    const state = this.stateRow();
    const file = this.state.storage.sql
      .exec<{
        workspace_id: string;
        canvas_id: string;
      }>("SELECT workspace_id,canvas_id FROM published_file WHERE id=1")
      .toArray()[0];
    const owner = prior
      ? { workspaceId: prior.workspaceId, canvasId: prior.canvasId }
      : state
        ? { workspaceId: state.workspace_id, canvasId: state.workstream_id }
        : file
          ? { workspaceId: file.workspace_id, canvasId: file.canvas_id }
          : null;
    if (
      owner &&
      (owner.workspaceId !== snapshot.workspaceId ||
        owner.canvasId !== snapshot.canvasId)
    )
      throw new Error("artifact_access_owner_mismatch");
    if (prior && prior.revision >= snapshot.revision) return { applied: false };
    if (prior?.archived && !snapshot.archived) return { applied: false };
    this.state.storage.transactionSync(() => {
      this.state.storage.sql.exec(
        `INSERT INTO artifact_access(id,workspace_id,canvas_id,revision,snapshot_json) VALUES(1,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,snapshot_json=excluded.snapshot_json
        WHERE excluded.revision>artifact_access.revision`,
        snapshot.workspaceId,
        snapshot.canvasId,
        snapshot.revision,
        JSON.stringify(snapshot),
      );
      if (snapshot.archived)
        this.state.storage.sql.exec(
          "INSERT INTO archived_canvases(workspace_id,canvas_id) VALUES(?,?) ON CONFLICT DO NOTHING",
          snapshot.workspaceId,
          snapshot.canvasId,
        );
    });
    return { applied: true };
  }

  async recordFilePublication(input: {
    workspaceId: string;
    canvasId: string;
    revision: number;
    file: PublishedArtifactFile;
  }): Promise<void> {
    await this.initialized;
    const request = parseRpcInput(
      z.strictObject({
        workspaceId: z.string().uuid(),
        canvasId: z.string().uuid(),
        revision: z.number().int().positive(),
        file: PublishedArtifactFileSchema,
      }),
      input,
      "artifact_file_publication",
    );
    const access = this.accessSnapshot();
    if (
      !access ||
      access.workspaceId !== request.workspaceId ||
      access.canvasId !== request.canvasId
    )
      throw new Error("artifact_file_owner_mismatch");
    if (
      access.archived ||
      this.canvasArchived() ||
      access.revision !== request.revision ||
      this.stateRow()
    )
      return;
    const existing = this.state.storage.sql
      .exec<{
        publication_json: string;
      }>("SELECT publication_json FROM published_file WHERE id=1")
      .toArray()[0];
    const prior = existing
      ? PublishedArtifactFileSchema.parse(JSON.parse(existing.publication_json))
      : null;
    if (
      prior &&
      Math.max(...prior.versions.map((version) => version.version)) >
        Math.max(...request.file.versions.map((version) => version.version))
    )
      return;
    this.state.storage.sql.exec(
      `INSERT INTO published_file(id,workspace_id,canvas_id,publication_json) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET publication_json=excluded.publication_json`,
      request.workspaceId,
      request.canvasId,
      JSON.stringify(request.file),
    );
  }

  /** The serving door. All authorization reads are from this object's own SQLite. */
  async admitRequest(input: {
    session: string | null;
    /** A person opened the page: a top-level navigation they or their app started, not one the page scripted. */
    opened?: boolean;
    /** The id in a `/__rally/files/<id>/<name>` request: answered with the admission. */
    uploadedFile?: string;
  }): Promise<ArtifactRequestAdmission> {
    await this.initialized;
    const request = parseRpcInput(
      z.strictObject({ session: z.string().nullable(), opened: z.boolean().optional(), uploadedFile: z.string().optional() }),
      input,
      "artifact_request_admission",
    );
    let digest: string | null = null;
    let viewer: {
      user_id: string;
      display_name: string;
      membership_incarnation: string | null;
    } | null = null;
    if (request.session) {
      digest = await sha256Hex(new TextEncoder().encode(request.session));
      viewer =
        this.state.storage.sql
          .exec<{
            user_id: string;
            display_name: string;
            membership_incarnation: string | null;
          }>(
            // Legacy sessions have no membership incarnation. Treat them as signed
            // out so private-site navigation can bootstrap a current identity.
            "SELECT user_id,display_name,membership_incarnation FROM viewer_sessions WHERE session_sha256=? AND redeemed_at IS NOT NULL AND expires_at>? AND membership_incarnation IS NOT NULL",
            digest,
            Date.now(),
          )
          .toArray()[0] ?? null;
    }
    // Read after the digest await: a snapshot that arrived meanwhile takes effect now.
    const access = this.accessSnapshot();
    if (!access) return { allowed: false, status: 503 };
    if (access.archived || this.canvasArchived())
      return { allowed: false, status: 404 };
    const candidate = viewer ? this.accessReaders.get(viewer.user_id) : null;
    const person =
      candidate?.incarnation === viewer?.membership_incarnation
        ? candidate
        : null;
    if (!person && !access.public)
      return { allowed: false, status: viewer ? 403 : 401 };
    // Only an admitted person's open renews the session, and only an open: the
    // page's own requests never do, which keeps the sleep guarantee above.
    let sessionExpiresAt: number | undefined;
    if (person && digest && request.opened) {
      sessionExpiresAt = Date.now() + VIEWER_SESSION_LIFETIME_MS;
      this.state.storage.sql.exec(
        "UPDATE viewer_sessions SET expires_at=? WHERE session_sha256=?",
        sessionExpiresAt,
        digest,
      );
    }
    const identity = {
      viewerId: person ? viewer!.user_id : null,
      viewerName: person ? viewer!.display_name : null,
      editor: person?.editor ?? false,
      revision: access.revision,
      ...(sessionExpiresAt === undefined ? {} : { sessionExpiresAt }),
    };
    const file = this.state.storage.sql
      .exec<{
        publication_json: string;
      }>("SELECT publication_json FROM published_file WHERE id=1")
      .toArray()[0];
    const state = this.stateRow();
    if (file && !state)
      return {
        allowed: true,
        kind: "file",
        ...identity,
        file: PublishedArtifactFileSchema.parse(
          JSON.parse(file.publication_json),
        ),
      };
    if (!state) return { allowed: false, status: 404 };
    return {
      allowed: true,
      kind: "site",
      workspaceId: state.workspace_id,
      ...identity,
      version: state.current_version,
      mode: state.mode,
      stateful: state.stateful === 1,
      manifest: ArtifactManifestSchema.parse(JSON.parse(state.manifest_json)),
      // Answered in the same call as admission, so showing an upload costs no
      // second hop. Only a file the site chose to serve.
      ...(request.uploadedFile === undefined ? {} : {
        uploadedFile: ((entry) => entry?.served ? entry : null)(this.uploadedFileRow(request.uploadedFile)),
      }),
    };
  }

  async publicationAddress(): Promise<{
    workspaceId: string;
    resourceId: string;
  } | null> {
    await this.initialized;
    const access = this.accessSnapshot();
    if (access?.archived || this.canvasArchived()) return null;
    const state = this.stateRow();
    if (state)
      return { workspaceId: state.workspace_id, resourceId: state.resource_id };
    const file = this.state.storage.sql
      .exec<{
        workspace_id: string;
        publication_json: string;
      }>("SELECT workspace_id,publication_json FROM published_file WHERE id=1")
      .toArray()[0];
    return file
      ? {
          workspaceId: file.workspace_id,
          resourceId: PublishedArtifactFileSchema.parse(
            JSON.parse(file.publication_json),
          ).resourceId,
        }
      : null;
  }

  /** Inspect the current publication; content serving always uses admitRequest. */
  async currentState(): Promise<{
    artifactId: string;
    workspaceId: string;
    workstreamId: string;
    resourceId: string;
    version: number;
    mode: "static" | "active";
    stateful: boolean;
    manifest: ArtifactManifest;
  } | null> {
    await this.initialized;
    const state = this.stateRow();
    if (!state) return null;
    return {
      artifactId: state.artifact_id,
      workspaceId: state.workspace_id,
      workstreamId: state.workstream_id,
      resourceId: state.resource_id,
      version: state.current_version,
      mode: state.mode,
      stateful: state.stateful === 1,
      manifest: ArtifactManifestSchema.parse(JSON.parse(state.manifest_json)),
    };
  }

  /** Record what the model's module threw, where a participant can read it. */
  async recordError(entry: {
    version: number;
    requestPath: string;
    message: string;
    stack: string | null;
  }): Promise<void> {
    await this.initialized;
    this.state.storage.sql.exec(
      `INSERT INTO error_log (occurred_at, artifact_version, request_path, message, stack)
       VALUES (?, ?, ?, ?, ?)`,
      Date.now(),
      entry.version,
      entry.requestPath.slice(0, 1_024),
      entry.message.slice(0, 4_000),
      entry.stack?.slice(0, 8_000) ?? null,
    );
    this.state.storage.sql.exec(
      `DELETE FROM error_log WHERE entry_id NOT IN (
         SELECT entry_id FROM error_log ORDER BY entry_id DESC LIMIT ?
       )`,
      ERROR_LOG_ENTRIES,
    );
  }

  async readErrors(): Promise<
    {
      occurredAt: number;
      version: number;
      requestPath: string;
      message: string;
      stack: string | null;
    }[]
  > {
    await this.initialized;
    return this.state.storage.sql
      .exec<{
        occurred_at: number;
        artifact_version: number;
        request_path: string;
        message: string;
        stack: string | null;
      }>(
        `SELECT occurred_at, artifact_version, request_path, message, stack
         FROM error_log ORDER BY entry_id DESC LIMIT ?`,
        ERROR_LOG_ENTRIES,
      )
      .toArray()
      .map((row) => ({
        occurredAt: row.occurred_at,
        version: row.artifact_version,
        requestPath: row.request_path,
        message: row.message,
        stack: row.stack,
      }));
  }

  /**
   * Drop one principal's viewer sessions, and name no children.
   *
   * The same method name and the same contract as every other object on the
   * access-revocation walk, over a different thing: this object holds no
   * WebSockets, so there is nothing to close and `state.getWebSockets()` would
   * find nothing. What it holds is sessions, and a session that survived a
   * membership ending would keep serving an artifact to someone who is no
   * longer in the workspace.
   *
   * It is a leaf: an artifact has no children, so the walk stops here.
   */
  async revokeSocketAccess(
    revocation: SocketAccessRevocation,
  ): Promise<Record<string, never>> {
    await this.initialized;
    const request = SocketAccessRevocationSchema.parse(revocation);
    const sessions = this.state.storage.sql
      .exec<{
        app_session_id: string | null;
      }>("SELECT DISTINCT app_session_id FROM viewer_sessions WHERE user_id = ?", request.userId)
      .toArray();
    for (const session of sessions) {
      if (
        await revocationClosesSession(this.env, request, {
          userId: request.userId,
          sessionId: session.app_session_id ?? undefined,
        })
      ) {
        // Redemption rotates the viewer digest while the D1 check is awaiting.
        // Its immutable app-session binding remains the revocation target.
        this.state.storage.sql.exec(
          "DELETE FROM viewer_sessions WHERE user_id = ? AND app_session_id IS ?",
          request.userId,
          session.app_session_id,
        );
      }
    }
    return {};
  }

  /**
   * Serve one request through the model's class, inside the facet.
   *
   * **Requests to a stateful artifact route through this object rather than
   * being served in the loader's own isolate**, and that is forced rather than
   * chosen: facet stubs cannot travel over RPC, so the object that owns the
   * facet is the only place that can forward into it. The serving Worker
   * already consults this object per request for the session check, so the hop
   * is one it was making anyway.
   */
  async fetchThroughFacet(request: Request): Promise<Response> {
    await this.initialized;
    const state = this.stateRow();
    if (!state) return new Response("artifact_not_published", { status: 404 });
    const facet = await this.facetFor(state);
    return await facet.fetch(request);
  }

  /**
   * Take one viewer's file for this site: `POST /__rally/files`.
   *
   * The serving Worker has already admitted the request through the audience
   * gate and the fetch-metadata fence, and hands over the request as a site's
   * handler would see it: viewer headers set, cookie stripped. Here, in order:
   * the opt-in, the size, the multipart body, the bytes stored as a Workspace
   * draft, then the site's `onUpload` hook, called once. A kept file is
   * committed and indexed for serving; a declined or failed one is deleted.
   *
   * This runs in the API Worker, beside the facet, because the Workspace row,
   * the cleanup ledger and the facet are all reachable from here and none is
   * from the serving Worker.
   */
  async acceptUpload(request: Request, viewer: { id: string } | null): Promise<ArtifactUploadAnswer> {
    await this.initialized;
    const state = this.stateRow();
    const manifest = state ? ArtifactManifestSchema.parse(JSON.parse(state.manifest_json)) : null;
    if (!state || state.stateful !== 1 || manifest?.uploads !== true) {
      return uploadAnswer(404, { error: "artifact_uploads_not_enabled" });
    }
    const maxBytes = numericEnv(this.env, "MAX_ATTACHMENT_BYTES", DEFAULT_MAX_ATTACHMENT_BYTES);
    // The whole body is measured, declared or streamed, before it is parsed,
    // so a file within a few kilobytes of the limit can answer 413 for its
    // multipart framing, and a chunked body without a length never buffers
    // past the limit.
    let body: Uint8Array<ArrayBuffer>;
    try {
      body = await readBoundedRequestBytes(request, maxBytes);
    } catch (error) {
      if (error instanceof ApiError && error.status === 413) {
        return uploadAnswer(413, { error: "artifact_file_too_large" });
      }
      throw error;
    }
    let form: FormData;
    try {
      form = await new Response(body, {
        headers: { "content-type": request.headers.get("content-type") ?? "" },
      }).formData();
    } catch {
      return uploadAnswer(422, { error: "artifact_file_missing" });
    }
    const file = form.get("file");
    if (!(file instanceof File)) return uploadAnswer(422, { error: "artifact_file_missing" });
    if (file.size === 0) return uploadAnswer(422, { error: "artifact_file_empty" });
    if (file.size > maxBytes) return uploadAnswer(413, { error: "artifact_file_too_large" });
    const fields: Record<string, string> = {};
    for (const [name, value] of form.entries()) {
      if (name === "file" || name === "uploadId" || typeof value !== "string") continue;
      fields[name] = value;
    }
    const rawUploadId = form.get("uploadId");
    const uploadId = typeof rawUploadId === "string" && /^[0-9a-f-]{36}$/iu.test(rawUploadId)
      ? rawUploadId.toLowerCase()
      : null;
    if (uploadId) {
      const first = this.state.storage.sql
        .exec<{ answer_json: string }>("SELECT answer_json FROM uploaded_files WHERE upload_id = ?", uploadId)
        .toArray()[0];
      if (first) return { status: 201, json: first.answer_json };
      if (this.uploadsInFlight.has(uploadId)) return uploadAnswer(409, { error: "artifact_upload_in_progress" });
      this.uploadsInFlight.add(uploadId);
    }
    try {
      return await this.storeAndDecide(state, file, fields, request, viewer, uploadId);
    } finally {
      if (uploadId) this.uploadsInFlight.delete(uploadId);
    }
  }

  private async storeAndDecide(
    state: z.infer<typeof ARTIFACT_STATE_ROW>,
    file: File,
    fields: Record<string, string>,
    request: Request,
    viewer: { id: string } | null,
    uploadId: string | null,
  ): Promise<ArtifactUploadAnswer> {
    const workspaceId = state.workspace_id;
    const artifactId = state.artifact_id;
    const id = uuidV7();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentSha256 = await sha256Hex(bytes);
    const name = truncateUtf16Safe(file.name || "file", 300);
    const declaredType = truncateUtf16Safe(file.type || "application/octet-stream", 160);
    const type = sniffMediaContainerMime(bytes) ?? verifyAttachmentMimeType(bytes, name, declaredType);
    const key = `${this.env.AVALON_REGION}/${workspaceId}/resources/${id}/${contentSha256}/${uuidV7()}`;
    const database = withWorkspaceRuntimeDatabase(this.env, workspaceId).DB;
    const at = new Date().toISOString();
    await putStagedResourceObject({
      database,
      payloads: this.env.PAYLOADS,
      objectRef: key,
      workspaceId,
      resourceId: id,
      objectKind: "original",
      value: bytes,
      options: {
        httpMetadata: { contentType: type, contentDisposition: contentDisposition("attachment", name) },
        customMetadata: { originalName: name, artifactId },
      },
      at,
    });
    const workspace = await this.workspace(workspaceId);
    const created = await workspace.createArtifactUpload({
      workspaceId,
      resourceId: id,
      artifactId,
      title: name,
      mimeType: type,
      contentRef: key,
      contentSha256,
      metadataJson: JSON.stringify({ originalName: name, size: file.size, declaredMimeType: declaredType, artifactId }),
      at,
    });
    if (created.outcome === "draft_exists") {
      // A fresh UUID that already names a row: nothing was written, so the
      // staged bytes go back to the reaper.
      await releaseStagedResourceObject(database, workspaceId, key).catch(() => undefined);
      throw new Error("artifact_upload_id_collision");
    }
    const siteFile: ArtifactSiteFile = { id, name, type, size: file.size, url: artifactFileUrl(id, name) };
    const discard = () => workspace.deleteArtifactUpload({ workspaceId, resourceId: id, artifactId })
      .catch(() => undefined);
    let decision: ArtifactUploadDecision;
    try {
      const facet = await this.facetFor(state);
      // The hook gets the request as a handler would, without its body: the
      // bytes stay here. It decides from the file's name, type and size and
      // the fields; `FILES.get` answers 409 for the file until it is kept,
      // since the index entry is written after this returns.
      this.uploadsAwaitingDecision.add(id);
      let raw: unknown;
      try {
        raw = await facet.rallyUpload(siteFile, fields,
          new Request(request.url, { method: "POST", headers: request.headers }), uploadId);
      } finally {
        this.uploadsAwaitingDecision.delete(id);
      }
      const parsed = ArtifactUploadDecisionSchema.safeParse(raw);
      if (!parsed.success) {
        await discard();
        return uploadAnswer(500, {
          error: zodDiagnosticCode(parsed.error, "artifact_upload_decision") ?? "artifact_upload_decision_invalid",
        });
      }
      decision = parsed.data;
    } catch (error) {
      // As a failed `fetch` does: the reason reaches the rail for an
      // identified uploader, and never the response.
      if (viewer) {
        await this.recordError({
          version: state.current_version,
          requestPath: ARTIFACT_FILES_PATH,
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? (error.stack ?? null) : null,
        }).catch(() => undefined);
      }
      await discard();
      return uploadAnswer(500, { error: "artifact_upload_hook_failed" });
    }
    const reply = decision.reply !== undefined ? { reply: decision.reply } : {};
    if (!decision.keep) {
      await discard();
      return uploadAnswer(decision.status ?? 403, { error: "artifact_upload_declined", ...reply });
    }
    // The reply is the page's answer, so it must be JSON before anything is
    // kept: a BigInt or a cycle the hook returned would otherwise throw after
    // the file was committed, leaving a kept file and no answer.
    let answer: ArtifactUploadAnswer;
    try {
      answer = uploadAnswer(201, { file: siteFile, ...reply });
    } catch {
      await discard();
      return uploadAnswer(500, { error: "artifact_upload_reply_invalid" });
    }
    // The index entry is written before the Workspace row is kept, never
    // after: the two live in different objects, and a crash between them
    // should leave what someone can see and fix. An entry whose draft the
    // reaper later takes is listed and answers 503 until deleted; a kept row
    // with no entry would be a file no list shows and no path removes.
    this.state.storage.sql.exec(
      `INSERT INTO uploaded_files(id, storage_key, type, name, size, served, upload_id, answer_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, key, type, name, file.size, decision.served ? 1 : 0, uploadId, answer.json, Date.now(),
    );
    const kept = await workspace.keepArtifactUpload({ workspaceId, resourceId: id, artifactId })
      .catch((error: unknown) => {
        this.state.storage.sql.exec("DELETE FROM uploaded_files WHERE id = ?", id);
        throw error;
      });
    if (kept.outcome !== "kept") {
      this.state.storage.sql.exec("DELETE FROM uploaded_files WHERE id = ?", id);
      throw new Error("artifact_upload_draft_missing");
    }
    return answer;
  }

  /**
   * One file this artifact kept, served or not, for the site's `FILES.get`;
   * `"pending"` while its `onUpload` hook is still deciding.
   */
  async uploadedFile(id: string): Promise<UploadedFileEntry | "pending" | null> {
    await this.initialized;
    return this.uploadedFileRow(id) ?? (this.uploadsAwaitingDecision.has(id) ? "pending" : null);
  }

  /**
   * Every file this artifact kept, newest first, for the Stored data panel,
   * and whether the live version takes uploads at all, so the panel can leave
   * the list out for a site that never asked for files.
   */
  async listUploadedFiles(): Promise<{ uploads: boolean; files: UploadedFileEntry[] }> {
    await this.initialized;
    const state = this.stateRow();
    const uploads = state ? ArtifactManifestSchema.parse(JSON.parse(state.manifest_json)).uploads === true : false;
    const files = this.state.storage.sql
      .exec<UploadedFileRow>(`SELECT id, storage_key, type, name, size, served, created_at
         FROM uploaded_files ORDER BY created_at DESC, id`)
      .toArray()
      .map(uploadedFileEntry);
    return { uploads, files };
  }

  /**
   * Take a file off this site. The Workspace row and bytes go first, unless a
   * conversation holds them, and the index entry after: if that call fails
   * the entry stays, so the file is still listed and the delete can be tried
   * again, rather than its row outliving every path that could remove it.
   * `false` when this artifact has no such file.
   */
  async deleteUploadedFile(id: string): Promise<boolean> {
    await this.initialized;
    if (!this.uploadedFileRow(id)) return false;
    const state = this.stateRow();
    if (state) {
      await (await this.workspace(state.workspace_id)).deleteArtifactUpload({
        workspaceId: state.workspace_id, resourceId: String(id), artifactId: state.artifact_id,
      });
    }
    this.state.storage.sql.exec("DELETE FROM uploaded_files WHERE id = ?", String(id));
    return true;
  }

  private uploadedFileRow(id: string): UploadedFileEntry | null {
    const row = this.state.storage.sql
      .exec<UploadedFileRow>(`SELECT id, storage_key, type, name, size, served, created_at
         FROM uploaded_files WHERE id = ?`, String(id))
      .toArray()[0];
    return row ? uploadedFileEntry(row) : null;
  }

  private workspace(workspaceId: string) {
    const id = asWorkspaceId(workspaceId);
    return durableObjectStubForWorkspace(this.env, this.env.WORKSPACE_DOS, id,
      workspaceDOName(this.env.AVALON_REGION, id));
  }

  /**
   * The artifact's stored shape, for the rail and the describe tool.
   *
   * Row counts follow `scope`: a viewer limited to their own rows sees how
   * many of a per-viewer table's rows are theirs, not how many exist.
   */
  async describeData(scope: ArtifactRowScope): Promise<{
    tables: {
      name: string;
      columns: { name: string; type: string }[];
      rowCount: number;
    }[];
  }> {
    await this.initialized;
    const state = this.stateRow();
    if (!state || state.stateful !== 1) return { tables: [] };
    const host = await this.facetFor(state);
    const described = await host.rallyDescribe();
    const viewerId = viewerOf(scope);
    if (viewerId === null) return described;
    const scoped = viewerTables(await host.rallySchema());
    const filtered = new Set(scoped.filtered.map((table) => table.name));
    const hidden = new Set(scoped.hidden);
    const tables = [];
    for (const table of described.tables) {
      if (hidden.has(table.name)) {
        tables.push({ ...table, rowCount: 0 });
      } else if (filtered.has(table.name)) {
        const counted = await host.rallyQuery(
          `SELECT COUNT(*) AS n FROM ${quoteIdentifier(table.name)} WHERE ${quoteIdentifier(VIEWER_COLUMN)} = ?`,
          [viewerId],
          1,
        );
        tables.push({ ...table, rowCount: Number(counted.rows[0]?.n ?? 0) });
      } else {
        tables.push(table);
      }
    }
    return { tables };
  }

  /**
   * Run one read against the artifact's database.
   *
   * The statement is admitted *before* it reaches the facet, by the supervisor
   * rather than by the code that runs it: an always-rollback transaction is not
   * an authorization boundary, and the rollback inside the facet is the second
   * line of defence rather than the first. A viewer-scoped read is refused on
   * a site that keeps private rows.
   */
  async queryData(
    sql: string,
    params: (string | number | null)[],
    maxRows: number,
    scope: ArtifactRowScope,
  ): Promise<ArtifactQueryResult> {
    await this.initialized;
    const state = this.stateRow();
    if (!state || state.stateful !== 1)
      return { ok: false, reason: "no_artifact_data" };
    // A refusal is a **domain outcome, not an exception**: a model writing the
    // wrong SQL is the ordinary case this contract exists to repair, and
    // throwing would log an uncaught rejection inside this object on every one
    // of them — burying the failures that are actually Rally's fault. The tool
    // layer turns this into the model-visible error.
    const admission = admitReadOnlyStatement(sql);
    if (!admission.admitted)
      return { ok: false, reason: "sql_refused", detail: admission.reason };
    const host = await this.facetFor(state);
    const statement = admission.sql;
    if (viewerOf(scope) !== null) {
      // Free SQL cannot be limited to one viewer's rows without rewriting it,
      // so a member runs it only on a site that keeps no private rows. Paging a
      // table is filtered on the column and stays available.
      const scoped = viewerTables(await host.rallySchema());
      if (scoped.filtered.length > 0) {
        return {
          ok: false,
          reason: "private_rows",
          detail:
            "This site keeps private rows, so free-form queries are not available here. Read a table with read_artifact_table instead: it returns every row of shared tables and only your own rows of private ones.",
        };
      }
    }
    const read = await host.rallyQuery(statement, params, maxRows);
    return {
      ok: true,
      columns: read.columns,
      rows: read.rows,
      rowCount: read.rowCount,
      truncated: read.truncated,
    };
  }

  /**
   * Run one row write against the artifact's database, for
   * `write_artifact_data`.
   *
   * **Who may call this is decided before it is reached**, by the tool's
   * wiring (`workstream-artifact-data-wiring.ts`): this object knows the
   * artifact, not the run. What it owns is what holds for every caller. The
   * statement is admitted here as one INSERT, UPDATE, DELETE or REPLACE, so
   * the site's schema stays its own code's. A viewer-scoped writer is refused
   * on a site that keeps private rows, for the reason `queryData` refuses that
   * reader: free SQL cannot be limited to one viewer's rows. And an archived
   * Canvas's artifact takes no write, from the same tombstone that refuses a
   * late publish.
   */
  async writeData(
    sql: string,
    params: (string | number | null)[],
    maxRows: number,
    scope: ArtifactRowScope,
  ): Promise<ArtifactWriteResult> {
    await this.initialized;
    const state = this.stateRow();
    if (!state || state.stateful !== 1)
      return { ok: false, reason: "no_artifact_data" };
    if (this.canvasArchived()) return { ok: false, reason: "canvas_archived" };
    const admission = admitDataWriteStatement(sql);
    if (!admission.admitted)
      return { ok: false, reason: "sql_refused", detail: admission.reason };
    const host = await this.facetFor(state);
    if (
      viewerOf(scope) !== null &&
      viewerTables(await host.rallySchema()).filtered.length > 0
    ) {
      return {
        ok: false,
        reason: "private_rows",
        detail:
          "This site keeps private rows, so only the person who published it can change its data from a Chat. Ask them, or use the site itself.",
      };
    }
    const written = await host.rallyWrite(admission.sql, params, maxRows);
    if (!written.ok)
      return { ok: false, reason: "sql_failed", detail: written.detail };
    return {
      ok: true,
      rowsWritten: written.rowsWritten,
      columns: written.columns,
      rows: written.rows,
      truncated: written.truncated,
    };
  }

  /** One page of one table, for the Data view and the CSV export. */
  async pageData(
    table: string,
    offset: number,
    limit: number,
    scope: ArtifactRowScope,
  ): Promise<ArtifactPageResult> {
    await this.initialized;
    const state = this.stateRow();
    if (!state || state.stateful !== 1)
      return { ok: false, reason: "no_artifact_data" };
    const host = await this.facetFor(state);
    // The allowlist is the *database's*, not the caller's: a name that is not a
    // real table in this facet never reaches SQL at all.
    const admitted = admitTableName(table, await host.rallyTableNames());
    if (!admitted.admitted)
      return { ok: false, reason: "table_refused", detail: admitted.reason };
    const viewerId = viewerOf(scope);
    if (viewerId !== null) {
      const scoped = viewerTables(await host.rallySchema());
      if (scoped.hidden.includes(table)) return { ok: true, rows: [] };
      if (scoped.filtered.some((candidate) => candidate.name === table)) {
        const page = await host.rallyQuery(
          `SELECT * FROM ${admitted.quoted} WHERE ${quoteIdentifier(VIEWER_COLUMN)} = ? LIMIT ? OFFSET ?`,
          [viewerId, limit, Math.max(0, offset)],
          limit,
        );
        return { ok: true, rows: page.rows };
      }
    }
    const page = await host.rallyPage(admitted.quoted, offset, limit);
    return { ok: true, rows: page.rows };
  }

  /**
   * Get the facet, aborting first whenever the running code cannot be confirmed.
   *
   * **The abort is defensive on purpose, and its necessity is not observable
   * locally.** `facets.abort` on a facet that is not running is a no-op, so
   * aborting when this object's in-memory tracking is cold — after
   * hibernation, or after a republish this process did not see — costs nothing,
   * while assuming costs a stale class serving live requests against a schema
   * that has moved. Storage survives the abort; only the code is reloaded.
   *
   * Removing this call leaves the workerd proofs passing, because the runtime
   * evidently reloads a facet whose class identity changed on its own. It stays
   * anyway: it is the reference platform's documented update lifecycle, the
   * behavior it guards against is a *cold-tracking* case a single-process test
   * does not reach, and the cost of keeping it is a no-op call. That it cannot
   * be shown load-bearing here is recorded rather than papered over.
   */
  private async facetFor(
    state: z.infer<typeof ARTIFACT_STATE_ROW>,
  ): Promise<Fetcher<ArtifactFacetHost>> {
    if (this.facetVersion !== state.current_version) {
      this.ctx.facets.abort(FACET_NAME, "artifact_version_changed");
      this.facetVersion = state.current_version;
    }
    const env = this.env;
    const exports = this.ctx.exports;
    return this.ctx.facets.get<ArtifactFacetHost>(FACET_NAME, async () => {
      const loader = env.ARTIFACT_LOADER;
      if (!loader) throw new Error("artifact_loader_binding_missing");
      // The revision keeps an isolate cached before a deploy, with older Rally
      // code, from answering for the new one.
      const worker = loader.get(
        `${artifactIsolateId(state.artifact_id, state.current_version)}:${FACET_HOST_REVISION}`,
        facetWorkerCode(env, exports, state),
      );
      return { class: worker.getDurableObjectClass<ArtifactFacetHost>(FACET_HOST_CLASS) };
    });
  }

  /** Remove every session, for an artifact whose resource was deleted. */
  async purge(): Promise<void> {
    await this.initialized;
    // `facets.delete` permanently removes the facet's database. It rides the
    // same lifecycle that deletes the resource, so an artifact's data does not
    // outlive the artifact.
    // Each upload's Workspace row goes before the index that names it, as
    // `deleteUploadedFile` does, so a failure leaves a purge to retry rather
    // than rows nothing lists. A run that was sent one keeps it.
    for (const { id } of this.state.storage.sql.exec<{ id: string }>("SELECT id FROM uploaded_files").toArray()) {
      await this.deleteUploadedFile(id);
    }
    this.ctx.facets.delete(FACET_NAME);
    this.facetVersion = null;
    this.state.storage.sql.exec(`DELETE FROM viewer_sessions`);
    this.state.storage.sql.exec(`DELETE FROM error_log`);
    this.state.storage.sql.exec(`DELETE FROM artifact_state`);
  }

  private stateRow(): z.infer<typeof ARTIFACT_STATE_ROW> | null {
    const rows = this.state.storage.sql
      .exec(
        `SELECT artifact_id, workspace_id, workstream_id, resource_id, region,
              current_version, mode, stateful, manifest_json
         FROM artifact_state WHERE id = 1`,
      )
      .toArray();
    return rows[0] ? ARTIFACT_STATE_ROW.parse(rows[0]) : null;
  }

  private pruneExpired(now: number): void {
    // An open code is dead a minute after it is minted, but its row carries the
    // session's year-long expiry; redemption clears `code_expires_at`, so a row
    // that still has one past its time was never redeemed.
    this.state.storage.sql.exec(
      `DELETE FROM viewer_sessions WHERE expires_at <= ? OR code_expires_at <= ?`,
      now,
      now,
    );
  }
}

type UploadedFileRow = {
  id: string;
  storage_key: string;
  type: string;
  name: string;
  size: number;
  served: number;
  created_at: number;
};

function uploadedFileEntry(row: UploadedFileRow): UploadedFileEntry {
  return {
    id: row.id,
    storageKey: row.storage_key,
    type: row.type,
    name: row.name,
    size: row.size,
    served: row.served === 1,
    createdAt: row.created_at,
  };
}

/**
 * The Worker Loader's code callback for a stateful artifact's facet.
 *
 * The loader may run this callback any number of times (once for each fresh
 * isolate behind the same stub), so everything it returns, the R2 body
 * included, is fetched and read inside it. Exported so a test can run it twice.
 */
export function facetWorkerCode(
  env: Pick<Env, "PAYLOADS">,
  exports: Cloudflare.Exports,
  state: Pick<
    z.infer<typeof ARTIFACT_STATE_ROW>,
    "artifact_id" | "workspace_id" | "current_version" | "manifest_json"
  >,
): () => Promise<WorkerLoaderWorkerCode> {
  const artifactId = state.artifact_id;
  const version = state.current_version;
  // Parsed rather than cast, like every other read of this column: it was
  // written by a possibly older deployment.
  const manifest = ArtifactManifestSchema.parse(JSON.parse(state.manifest_json));
  return async () => {
    const moduleKey = manifestServerModuleKey(manifest);
    const module = moduleKey ? await env.PAYLOADS.get(moduleKey) : null;
    if (!module) throw new Error("artifact_server_module_missing");
    return {
      compatibilityDate: ARTIFACT_COMPATIBILITY_DATE,
      // Rally's own module is the main one and imports the model's, so the
      // facet never loads the model's class directly.
      mainModule: FACET_HOST_MODULE,
      modules: {
        [FACET_HOST_MODULE]: FACET_HOST_MODULE_SOURCE,
        [ASSET_SHIM_MODULE]: ASSET_SHIM_SOURCE,
        "index.js": await module.text(),
      },
      // Scoped bindings and no network: published files and asynchronous
      // Sidekick admission for this app. The skill teaches
      // `this.env.ASSETS.fetch(request)` as the last line of `SiteData.fetch`,
      // and with an empty env every stateful site answered the routes its
      // model wrote and threw on its own `index.html`.
      //
      // A stub rather than a reader object because the loader's env
      // serializer rejects a value carrying a function; the bucket behind it
      // stays in the API Worker.
      env: {
        RALLY_SIDEKICKS: exports.ArtifactSidekickLoopback({
          props: ArtifactSidekickAddressSchema.parse({ workspaceId: state.workspace_id, artifactId, artifactVersion: version }),
        }),
        RALLY_FILES: exports.ArtifactFilesLoopback({ props: { artifactId } }),
        RALLY_ASSETS: exports.ArtifactAssetLoopback({
          props: {
            artifactId,
            version,
            ...(manifest.assetStore ? { assetStore: manifest.assetStore } : {}),
            assets: manifest.assets.map((asset) => ({
              path: asset.path,
              contentType: asset.contentType,
              sha256: asset.sha256,
            })),
          },
        }),
      },
      globalOutbound: null,
    };
  };
}
