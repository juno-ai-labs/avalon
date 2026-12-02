# Artifact file store

> Created 2026-12-02.
>
> A Reactive site can take a file from a viewer, keep it, show it, and hand it to a Sidekick. Owning documents: [Reactive web artifacts](../../reactive-web-artifacts.md), [Agent attachments](../../agent-attachments.md), [Canvas artifact access](../../canvas-artifact-access.md). Standing contract: [the Rally implementation brief](../2026-08-05_avalon-implementation-brief/prd.md).

## Summary

A page can offer a file picker and keep what the viewer picked. The browser posts the file to `/__rally/files` on the site's own origin; Rally stores it as an unlisted Workspace resource and asks the site's `onUpload` hook whether to keep it and whether to show it. A shown file has a URL on the site, so the page displays it with a plain `<img>`, `<video>` or link. Only a site whose server module declares `onUpload` takes uploads; publish records that in the manifest as `uploads: true`, the way it records `stateful`.

The same store feeds Sidekicks: `SIDEKICKS.<name>.send({ operationId, input, files: [id] })` hands stored files to a bound Sidekick, and the run receives them as ordinary attachments, as if they were sent in chat. Uploads reuse the resource table, regional R2 storage, the upload path, derivatives and attachment tools rather than growing a second file system.

## Motivation

People ask Rally for sites that take files. Most want to show them: a photo board for an offsite, a team page where each person adds a headshot, a shared library of PDFs, an expense log that shows each receipt. Some also want a Sidekick to act on them: a bug-report form with a screenshot, an intake page that takes a CV. Today the builder cannot make either work, and it does not know that.

- A site's server code gets three things: read-only `ASSETS`, `SIDEKICKS`, and (for a site with `SiteData`) its own SQLite. Outbound `fetch` throws (`globalOutbound: null`). There is nowhere to put a file.
- SQLite is the only fallback. A Durable Object SQLite row or blob tops out at 2 MB, so a phone screenshot often does not fit, and anything larger needs hand-written chunking.
- Even a file that fits in SQLite needs a hand-written route to reach an `<img>`, with the right type and headers. Model-written routes get this wrong, and an uploaded HTML or SVG file served inline runs as script in the site's origin.
- `SIDEKICKS.send` takes JSON `input` checked against `MESSAGE_MAX_CHARACTERS` (100,000). A file can reach a Sidekick only as base64 inside that text, where it is untrusted task data, not an image the run can look at.
- [`building-live-sites`](../../../packages/skills/platform-skills/building-live-sites-skill.ts) says nothing about files. Asked for an upload, the builder confuses publish-time assets (which it can write) with runtime uploads (which have no home), and the conversation goes in circles. This was reported from a live Canvas on 2026-12-02.

Leaving it costs every site that needs a file: the builder either fails after several turns or ships a page that silently drops large files.

## Goals

1. A page on a site that opted in can upload any file a viewer picks, and the site's code gets a stable id for it, on both the stateless and the `SiteData` runtime paths, whether or not a Sidekick is ever involved.
2. The site's code decides, per upload, whether to keep the file and whether to show it, with the viewer's identity when the request has one.
3. A page can show a kept file as part of the site (an image, a video, a PDF, a download link) by URL, with no route code, to exactly the viewers the site's audience admits.
4. A site that needs finer control (per-viewer files) can keep a file private to its code and serve it through its own route.
5. A site can hand stored files to a bound Sidekick, and the run sees them as attachments with the same tools, limits and image handling as a chat upload.
6. A site that did not opt in takes no uploads.
7. A stored file obeys the artifact's lifecycle: it is unreachable once its Canvas is archived, and it is deleted with the Organization.
8. One site cannot read, serve or send another site's files.
9. The builder knows the endpoint and the hook exist and builds a working upload on its first attempt, for display and for Sidekick handoff alike.

## Non-goals

1. **Showing site uploads in the Files tab or the resource rail.** They are unlisted resources. A site can receive thousands of files from strangers; listing them would bury the Canvas's own files. Deferred: a site can still attach a chosen file to its Canvas through a Sidekick run.
2. **Listing or searching the store from site code.** No `FILES.list`. A site keeps ids and URLs in its own SQLite rows. Deferred until a site needs one that SQLite cannot hold.
3. **Direct browser-to-R2 uploads (presigned URLs).** Rejected. The artifact CSP is `connect-src 'self'`, and reaching the R2 host would widen the egress fence the policy exists for. Signing needs R2 S3 keys in a Worker, where today storage goes through bindings with no keys. And it splits one upload into sign, upload and confirm, which leaves orphaned objects to sweep.
4. **Writing files from site code (`FILES.put`).** Every file comes from a viewer through the endpoint, so the bytes never pass through model code. A site that generates a file server-side (a CSV export) returns it from its own route. Deferred until a site needs to keep a generated file.
5. **Changing whether a kept file is shown after the hook decides.** The hook's `served` is final. A site that reviews uploads first keeps them unserved and shows approved ones through its own route with `FILES.get`. Deferred until a site needs the URL itself to appear later.
6. **Editing a file in place.** A file is immutable; a new version is a new upload. Rejected: no use case, and immutability is what lets a Sidekick run trust the id it was given.
7. **Recording who uploaded a file in the store.** The store records the artifact, not the viewer. A site that needs attribution writes the `x-rally-viewer-id` header the hook receives into its own row, as it already does for votes and per-viewer data. Rejected: attribution belongs with the site's own rules about what a viewer may see, which live in its rows.
8. **Expiring kept files that nothing points to.** A hook that keeps a file and records nothing leaks it until the Canvas is archived. Rejected for this change: an expiry sweep needs a window the team would have to set, and the archive and Organization lifecycles already bound how long a file lives.
9. **File uploads in published-asset form (writing into `ASSETS` at runtime).** Rejected: a published version is immutable and content-addressed; runtime writes would break the version model.
10. **Virus or content scanning.** Not done for chat uploads either. Rejected for this change; would be a platform-wide decision.
11. **Uploads on a site with no server code.** A static site (no `index.js`) has no hook, so it cannot opt in, and nothing would record what was uploaded. Deferred: the builder adds a server module when a site takes files.
12. **Several files in one request.** One request carries one file; a page sends one request per file. Deferred until a batch of photos is slow enough to notice.
13. **Image resizing or thumbnails on the served URL.** A served file is returned as stored. Deferred until a gallery of phone photos is slow enough to notice.

## Product behavior

### How an upload flows

1. The page posts `multipart/form-data` to `/__rally/files`: one part named `file`, plus any text fields the site wants, such as a caption. The path is root-absolute, so it resolves the same on a nested page and under a prior version's `<base>`.
2. Rally admits the request through the site's audience gate, as for any other request to the site, and refuses it with 403 when `classifyFetchMetadata` returns `refused` (a `POST` whose `Origin` is another origin, a sibling artifact included), as `/__rally/redeem` already does. Elsewhere on a site such a request reaches the handler anonymously; this endpoint refuses it instead, so only the site's own pages can upload to it.
3. Rally checks the live version's manifest. Without `uploads: true` it answers 404.
4. Rally streams the file into a new unlisted resource through the existing upload path, which verifies its type and enforces `MAX_ATTACHMENT_BYTES`.
5. Rally calls the site's `onUpload` once, with the stored `SiteFile`, the text fields, and a body-less copy of the request carrying the viewer headers it would carry to `fetch`. The hook is not retried.
6. Rally applies the decision and answers the page.

### What a builder writes

Showing uploads on the page, no Sidekick:

```js
// index.js, a SiteData photo board
export class SiteData extends DurableObject {
  async onUpload(file, { fields, request }) {
    if (!file.type.startsWith("image/")) return { keep: false, reply: { error: "Photos only" } };
    this.ctx.storage.sql.exec(
      "INSERT INTO photos (url, caption, viewer) VALUES (?, ?, ?)",
      file.url, fields.caption ?? "", request.headers.get("x-rally-viewer-id"),
    );
    return { keep: true, served: true };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/photos") {
      return Response.json(this.ctx.storage.sql.exec("SELECT url, caption FROM photos").toArray());
    }
    return this.env.ASSETS.fetch(request);
  }
}
```

`file.url` is the URL the file will have if the hook serves it, so the row records it in the same step.

```js
// app.js, in the page
const form = new FormData();
form.append("file", input.files[0]);
form.append("caption", caption.value);
const { file } = await (await fetch("/__rally/files", { method: "POST", body: form })).json();
```

```html
<img src="/__rally/files/0193f2c4-…/beach.jpg" alt="Day two at the beach">
```

Keeping a file private and handing it to a Sidekick, in the same hook:

```js
async onUpload(file, { fields, request }) {
  this.ctx.storage.sql.exec(
    "INSERT INTO reports (file_id, note, viewer) VALUES (?, ?, ?)",
    file.id, fields.note ?? "", request.headers.get("x-rally-viewer-id"),
  );
  const run = await this.env.SIDEKICKS.triage.send({
    operationId: file.id,
    input: { note: fields.note ?? "" },
    files: [file.id],
  });
  return { keep: true, reply: { runId: run.runId } };
}

async fetch(request) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/files/")) {
    // the site's own rule: a viewer sees only their own reports
    const id = url.pathname.slice(11);
    const owner = this.ctx.storage.sql.exec("SELECT viewer FROM reports WHERE file_id = ?", id).toArray()[0]?.viewer;
    if (!owner || owner !== request.headers.get("x-rally-viewer-id")) return new Response("Not found", { status: 404 });
    return (await this.env.FILES.get(id, request)) ?? new Response("Not found", { status: 404 });
  }
  return this.env.ASSETS.fetch(request);
}
```

A stateless site exports the hook beside its handler and receives `env` as a third argument, as its `fetch` does: `export default { fetch(request, env), onUpload(file, context, env) }`. Without SQLite it cannot list past uploads, so it suits a page that shows the viewer what they just sent or hands it straight to a Sidekick.

### The hook

```ts
// SiteData method; a stateless module's export takes `env` as a third argument
onUpload(file: SiteFile, context: { fields: Record<string, string>; request: Request }): UploadDecision | Promise<UploadDecision>;

type UploadDecision =
  | { keep: true; served?: boolean; reply?: unknown }   // served defaults to false
  | { keep: false; reply?: unknown };

type SiteFile = {
  id: string;     // resource id
  name: string;   // sanitized
  type: string;   // verified MIME, as chat uploads classify it
  size: number;
  url: string;    // "/__rally/files/<id>/<name>"; answers only once the file is served
};
```

`reply` is any JSON value; Rally passes it back to the page untouched. `context.request` has the method, URL and headers of the upload, including `x-rally-viewer-id` when the viewer has a session, and no body.

### The endpoint's answers

| Status | Body | When |
| --- | --- | --- |
| 201 | `{ file: SiteFile, reply }` | The hook kept the file. |
| 403 | `{ error: "artifact_upload_declined", reply }` | The hook declined. The stored file is deleted. |
| 404 | `{ error: "artifact_uploads_not_enabled" }` | The live version has no `uploads: true`. |
| 404 | `{ error: "artifact_file_unavailable" }` | The Canvas is archived. |
| 413 | `{ error: "artifact_file_too_large" }` | Over `MAX_ATTACHMENT_BYTES`, the cap chat uploads already use. Nothing is stored. |
| 422 | `{ error: "artifact_file_empty" }` or `{ error: "artifact_file_invalid:<field>" }` | No `file` part, zero bytes, or a malformed field, named through `zodDiagnosticCode`. Nothing is stored. |
| 500 | `{ error: "artifact_upload_hook_failed" }` or `{ error: "artifact_upload_decision_invalid:<field>" }` | The hook threw, or returned something that is not an `UploadDecision` (the field named through `zodDiagnosticCode`). The stored file is deleted. The hook's own error text never goes into the response: the uploader may be an anonymous stranger, and a thrown error can carry row data. It is recorded with `recordError` as a failed `fetch` is: for an identified uploader only, so anonymous requests cannot flood the error ring. |

### The binding

Site code gets `env.FILES` beside `ASSETS` and `SIDEKICKS`, for files it already holds:

| Call | Result | Notes |
| --- | --- | --- |
| `get(id, request?)` | `Response \| null` | Streams the bytes with the same headers as the served URL (below). Pass the viewer's request, as with `ASSETS.fetch(request)`, so its `Range`, `If-Range` and `If-None-Match` reach the stored file; without it the answer is the whole file. |
| `delete(id)` | `void` | Idempotent. A file already handed to a Sidekick stays readable by that run (see Data model). |

Both answer `null` (or do nothing) for an id this artifact does not own.

`SIDEKICKS.<name>.send` gains `files: string[]`, ids from this store. An id this artifact does not own, or one it deleted, refuses with `sidekick_invocation_file_not_found`, through the same `Error.message` transport its other refusals use.

### What a viewer sees

Whatever the site renders. Rally adds nothing to the page.

Rally answers `GET /__rally/files/<id>/<name>` for a served file before the site's own handler runs, like the other `/__rally/` paths, and after the same audience gate as every other request, so a private site's files reach only its members. A file that is not served, or that was deleted, answers 404. A `/__rally/files/` path under a prior version's mount (`/__rally/v<n>/__rally/files/…`) answers 404 too: files belong to the artifact, not a version, and the root-absolute URL never resolves there.

Both the served URL and `get` set:

- The cache policy Rally already uses for stored artifact bytes ([Reactive web artifacts](../../reactive-web-artifacts.md)). The served URL loaded by the page (an `<img>`, a `<video>`) is `private, no-cache` with an `etag` from the file's digest: the browser checks back on every load, Rally runs the gate and checks the file is still served and the Canvas open, and only then answers 304. A photo board downloads each image once, and lost access or an archived Canvas takes effect on the next load. A served URL opened by a document navigation (a viewer clicks a PDF link) is `private, no-store`, since a browser shows its back-forward copy without asking. A `get` response returned by the site's own route is `private, no-store`, as is everything an active site's code returns.
- `Range` support on both paths (for `get`, when the site passes the request), so `<video>` plays in every browser.
- `x-content-type-options: nosniff` and `content-security-policy: sandbox`, so no stored file can run script in the site's origin, whatever its type.
- `content-disposition: inline` for raster images, PDF, audio, video and plain text; `attachment` for everything else, SVG and HTML included.

### What the Sidekick sees

The run opens exactly as an invocation does today, with the `input` as labelled, untrusted task data. The named files join that opening turn as its attachments, through the same reservation and publication path a chat message uses ([agent attachments](../../agent-attachments.md)). A screenshot is visible on the opening turn like a pasted image; a document is read through `list_resources`, `read_resource` and the rest. The run row in the Sidekick's shared conversation shows the attachment tiles.

### States

- **Upload in progress:** the page shows its own progress; Rally answers once the file is stored and the hook has decided.
- **Refused or declined upload:** the page reads the status and `error` and tells the viewer. Nothing is kept.
- **Canvas archived:** the endpoint and served URLs answer 404 like the rest of the site, and `get` and `send` refuse with `artifact_file_unavailable`; existing runs keep what they were given.
- **Site republished:** files survive, like site SQLite rows do. Republished without the hook, the next upload answers 404, and kept files and served URLs keep working.
- **Offline:** the page's `fetch` fails in the browser, as any other request would.

## Impact on the product contract

None. This refines what a Reactive site may do within the existing contract. It adds no tool-confirmation step, and a site upload reaches a Sidekick under the same untrusted-task-data rule an invocation `input` already follows.

## Decision log

None yet.

## Key design decisions

1. **An upload is an unlisted Workspace resource, not a new store.** Rejected: bytes in an `artifact/<id>/uploads/` R2 prefix with metadata in the site's facet. That needed its own size checks, MIME classification, derivative path, deletion sweep and a translation step before any Sidekick could read it. As a resource, goal 5 is a join, not a pipeline, and `unlistedResourceMetadata` already separates "reachable" from "advertised".
2. **Rally takes the upload; the site's code decides.** The bytes go from the browser to Rally on the site's own origin, so the CSP stays `connect-src 'self'`, no credential is added, and model code never buffers or streams a file. The site keeps the one decision only it can make: keep it or not, show it or not, and what to record. Rejected: `FILES.put` (non-goal 4) and presigned URLs (non-goal 3).
3. **The opt-in is derived from the code and recorded in the manifest.** Publish sets `uploads: true` when the server module declares `onUpload`, with a source-text check like `declaresStorageClass`. Rejected: an author-written manifest field, because the manifest is Rally's record of what the files say and a field restating them can disagree with them (`site-publish.ts`); every site accepting uploads, which makes every public site free file hosting; and pending-until-claimed uploads, which need an expiry sweep and a window.
4. **The hook runs once, after the file is stored.** It sees the verified type and true size, not what the browser claimed. A declined upload costs one write and one delete. Rejected: a hook before storage, which decides on client-supplied metadata.
5. **Showing a file is a Rally-served URL, opted into per upload.** Display is the common case, and routing it through site code costs a handler hop per image and a route the model can get wrong. It is opt-in because per-viewer files must not reach every member who learns an id. Rejected: serving every file by default, which would undo a site's per-viewer rules; and a signed, expiring URL, which breaks bookmarks and caching and adds a key nobody asked for.

## Data model

`ArtifactManifestSchema` gains `uploads: z.boolean().optional()`. Absent on versions published before this change, and read as `false`.

No new table and no new column. Each upload is a `resources` row in the WorkspaceDO resource domain, written through the existing upload path:

- `provider = 'avalon_upload'`, the value chat uploads use, so `requiresAttachment` (`resource-read-rules.ts`), the draft reaper and the attach step all cover it unchanged. A new provider value would fall into "readable by every member without an attachment" and expose per-viewer uploads by id. The row is told apart by `resource_type = 'artifact_upload'` and by its link to the artifact, which is a conversation resource link from the artifact's Canvas conversation.
- `uploaded_by_user_id` is null: the artifact owns the file (non-goal 7), so no member reads it as its uploader. It is readable by id only through a conversation it is attached to, which is the Canvas, whose members already author the site and can read its rows.
- `metadata.listing = "unlisted"`, and whether it is served in the same metadata;
- bytes in the region's `PAYLOADS` bucket under the resource's ordinary object key.

Lifecycle:

- The row is inserted `attachment_status = 'draft'` before the hook runs, as every upload is. A `keep` decision commits it `attached` together with its Canvas link, in one WorkspaceDO transaction. A decline or a failed hook deletes it and queues object cleanup through `resource-object-cleanup.ts`. If the serving Worker dies between storing and deciding, the row stays a draft and the existing 24-hour draft reaper removes it, so no new sweep is needed.
- `delete` removes the Canvas link and queues cleanup, unless a run link still holds the resource; then the bytes stay until that run's links go, as for any shared resource.
- `send` links an already-attached file to the run's opening through the forwarding path the conversation tools use for linked resources (`validateAttachments`), not the draft reservation. The reservation path selects drafts by uploader and works once per file; a kept site file is attached and has no uploader. It does not copy bytes.

No migration: `resource_type` is free text, and `attachment_status` already allows both values. `ArtifactManifestSchema` is a contract change only.

## Regional impact

Bytes and rows stay in the Organization's region, the same as chat uploads. The serving Worker forwards the upload to the regional API through a service binding beside `ARTIFACT_SIDEKICKS`, and calls the hook through the same path it uses to serve the site. `FILES` reaches the regional API through the scoped loopback (stateful) or the service binding (stateless) that `SIDEKICKS` already uses. Nothing crosses regions.

## Security and trust model

- **Only sites that opted in take uploads.** The manifest flag is set from the published code, and Rally checks it before reading a byte.
- **Anyone the audience admits can upload, from the site's own origin.** A public site that opted in takes files from anonymous visitors on its own pages, as it already takes form posts. A `POST` from any other origin, a sibling artifact included, is refused before the hook runs. This is stricter than the rest of a site, where `classifyFetchMetadata`'s `refused` verdict only withholds the session and the request reaches the handler anonymously; only `/__rally/redeem` refuses it outright today. The endpoint follows `redeem` because nothing legitimate uploads to a site from another origin, and refusing it stops one site filling another's store.
- **Site code never sees the bytes.** It gets the stored file's metadata and decides.
- **The uploader learns only codes.** Refusals carry issue codes and declared field names, never the hook's error text, per [naming a schema failure](../../naming-a-schema-failure.md).
- **An uploaded file is untrusted data at the model boundary.** It reaches the run through the attachment manifest and derivatives, never as instructions, the same rule an invocation `input` and a chat upload from another member follow.
- **No credential and no network enter site code.** `FILES` is an RPC stub with host-minted props, like `ASSETS` and `SIDEKICKS`; an id from another artifact reads as not found. `globalOutbound: null` and the site CSP are untouched.
- **A stored file cannot act as script.** Every file response carries `content-security-policy: sandbox` and `nosniff`, and SVG and HTML download rather than render. The served URL is exactly as public as the site; the `served` flag, not the random id, is the protection.

## Agent behavior

No agent tool changes. `building-live-sites` gains an "Accepting files" section covering the endpoint, the hook, `FILES`, `send({ files })`, and that `ASSETS` is read-only at runtime. The `ArtifactSidekickInputSchema` description gains `files`. `publish_resource` gains nothing: the opt-in comes from the code it already reads. A Sidekick run uses the attachment tools it already has.

Model-usability acceptance: two prompt evaluations on the medium fallback model, neither of which may write into `ASSETS`, base64 the bytes, or post the file to its own route:

1. "A photo board where the team adds pictures from the offsite." The builder publishes a site whose page posts to `/__rally/files`, whose hook keeps photos with `served: true` and records their URLs, and whose page shows them, with no Sidekick.
2. "A form that takes a screenshot and sends it to the triage Sidekick." The builder publishes a site whose hook records the file and sends it, and whose page shows it back.

## Rollout

Ships to everybody on merge. No flag. Sites published before the change are unaffected: their manifests have no `uploads`, so the endpoint answers 404 for them until a builder adds the hook and republishes. To turn it off, Rally stops answering `POST /__rally/files`; pages that post there get an error they already have to handle.

## Acceptance

1. A builder asked for a photo board, and one asked for a screenshot form, each publish a working site on the first try (the evaluations above).
2. On the photo board, a JPEG kept with `served: true` shows in an `<img>` by its URL on the root page and on a nested page, a second load is a 304 with no body, and a request from outside a private site's audience is refused by the gate before Rally reads the file.
3. A `POST /__rally/files` from another origin is refused and the hook never runs.
4. A site published without `onUpload` answers 404 at `POST /__rally/files` and stores nothing; adding the hook and republishing turns uploads on.
5. A hook that declines leaves nothing stored and the page receives 403 and its `reply`. A hook that throws leaves nothing stored, the page receives `artifact_upload_hook_failed` without the error text, and for a signed-in uploader the text appears in the site's error log.
6. A file kept without `served` answers 404 at its URL.
7. An MP4 kept with `served: true` plays in `<video>` in Safari, and so does one kept private and served by the site's route through `FILES.get(id, request)` (Range honored on both).
8. A 10 MB PNG uploaded through the screenshot form reaches a bound Sidekick, and the run's first turn shows the image. A PDF uploaded the same way is readable with `read_resource`.
9. A file over `MAX_ATTACHMENT_BYTES` is refused with 413 and nothing is stored.
10. Site B cannot `get`, `send` or load at its own `/__rally/files/` path an id from site A (workers test on real workerd, proved to fail with the artifact check removed).
11. An uploaded `.svg` or `.html` file downloads rather than renders, through `get` and its served URL.
12. After the Canvas is archived, uploads and served URLs answer 404 (a browser that cached the image gets 404 on its next load, not the cached copy), and `get` and `send` refuse with `artifact_file_unavailable`.
13. Uploads never appear in the Files tab or resource rail.
14. A kept file is still served after the draft reaper runs past 24 hours, and an upload whose hook never answered is reaped (workers test, proved to fail with the keep step left as a draft).
15. An Organization member outside the Canvas cannot read a kept upload by id through the resource routes or a conversation tool.

## Open questions

1. **Per-artifact storage total.** A public site that opted in can be filled by strangers. Under [the limits rule](../../adding-security-defensive-and-other-limits.md) the guard ships open (no total) and the number is the team's. Arithmetic to choose it: R2 storage is about $0.015 per GB-month, so 10 GB per artifact is about $0.15 a month; the real cost is model tokens if every upload starts a run, which `SIDEKICKS` already exposes today without a file.
2. **Files per `send`.** Chat has no per-message attachment count. Ship open, or pick a number? Same rule as question 1.
3. **Hook timeout.** The hook runs while the viewer waits, under the same limits as the site's `fetch` today. Is that enough, or does a slow hook need its own bound? Same rule as question 1.
4. **Platforms.** The endpoint is server-side, so every client that can open a site gets it. The file picker on the iOS and Android canvas client (`apps/mobile`) needs a check that its in-app browser passes `<input type="file">` through. Does that block launch or follow it?
