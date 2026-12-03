/**
 * Files a site's viewers upload, as the site serves them.
 *
 * A page posts a file to `/__rally/files`; the site's `ArtifactHostDO` stores it
 * as a Workspace resource and asks the site's `onUpload` hook what to do. What
 * the host keeps for serving is a small index of the files it owns (id, object
 * key, type, name, whether it is served), so showing an upload never leaves the
 * artifact's own object. This module holds what both serving paths share (the
 * Rally route `GET /__rally/files/<id>/<name>` and a site's own
 * `env.FILES.get(id, request)`): the headers a stored file is sent with, and
 * the loopback a stateful site's isolate holds as `FILES`.
 *
 * See `docs/reactive-web-artifacts.md` and the artifact file store PRD.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { asArtifactId } from "@rally/contracts";

import type { Env } from "../env";
import { contentDisposition } from "../lib/content-disposition";
import { durableObjectStubForArtifact } from "../lib/durable-object-namespace";
import { artifactHostDOName } from "../durable-objects/names";
import { storedObjectResponse } from "./stored-object-response";

/**
 * The exact types an upload is shown as rather than downloaded. None of them
 * can run script. SVG and every `+xml` type are left out on purpose: both can.
 * Matched exactly, parameters and case aside, so a type only resembling one of
 * these downloads.
 */
const INLINE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "audio/mpeg",
  "audio/mp4",
  "video/mp4",
  "video/webm",
  "text/plain",
]);

/**
 * How a stored upload is sent: its own type and `inline` when it is on the
 * allowlist; otherwise `application/octet-stream` as an attachment, so no
 * browser renders it and no HTML rewriting downstream mistakes it for a page.
 *
 * Every upload but a PDF also asks for a CSP `sandbox`, so it can never run
 * as a page of the site's origin even if a browser renders it; the serving
 * Worker keeps it when it applies the artifact policy, on both serving paths.
 * Not on a PDF: Chromium's viewer refuses a sandboxed document, and a PDF is
 * on the inline list because people expect to read it in place.
 */
export function uploadedFileHeaders(type: string, name: string): Record<string, string> {
  const essence = type.split(";")[0]!.trim().toLowerCase();
  const inline = INLINE_TYPES.has(essence);
  return {
    "content-type": inline ? type : "application/octet-stream",
    "content-disposition": contentDisposition(inline ? "inline" : "attachment", name),
    ...(essence === "application/pdf" ? {} : { "content-security-policy": "sandbox" }),
  };
}

/** One kept file as the host's index records it. */
export type UploadedFileEntry = {
  id: string;
  storageKey: string;
  type: string;
  name: string;
  size: number;
  served: boolean;
  createdAt: number;
};

/** The id and display name a `/__rally/files/<id>/<name>` path names, or `null`. */
export function parseUploadedFilePath(pathname: string, filesPath: string): { id: string } | null {
  if (!pathname.startsWith(`${filesPath}/`)) return null;
  const [id, ...rest] = pathname.slice(filesPath.length + 1).split("/");
  if (!id || rest.length !== 1 || !rest[0]) return null;
  return /^[0-9a-f-]{36}$/u.test(id) ? { id } : null;
}

export interface ArtifactFilesLoopbackProps {
  artifactId: string;
}

/**
 * The `FILES` binding a stateful site's isolate holds: its own uploads, by id.
 *
 * A stub of a real entrypoint for the same reason as `ArtifactAssetLoopback`:
 * the loader cannot clone an object carrying functions. Every call reads the
 * artifact's own host index, so an id another artifact owns is not found.
 */
export class ArtifactFilesLoopback extends WorkerEntrypoint<Env, ArtifactFilesLoopbackProps> {
  /** The file as a response, served or not; `Range` and conditionals are honoured. */
  async get(id: string, request: Request): Promise<Response> {
    const entry = await this.host().uploadedFile(String(id));
    if (!entry) return new Response("Not found", { status: 404 });
    // Asked from inside `onUpload`, before the hook has kept the file.
    if (entry === "pending") return new Response("Not kept yet: onUpload is still deciding", { status: 409 });
    const served = await storedObjectResponse(this.env.PAYLOADS, entry.storageKey, request,
      uploadedFileHeaders(entry.type, entry.name));
    return served ?? new Response("Temporarily unavailable", { status: 503 });
  }

  /** Remove the file from the site. A Sidekick run that holds it keeps it. */
  async delete(id: string): Promise<boolean> {
    return await this.host().deleteUploadedFile(String(id));
  }

  private host() {
    return durableObjectStubForArtifact(this.env as never, this.env.ARTIFACT_HOSTS,
      artifactHostDOName(this.env.AVALON_REGION, asArtifactId(this.ctx.props.artifactId)));
  }
}
