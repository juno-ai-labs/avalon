# Artifact file store

> Created 2026-12-02.
>
> A Reactive site can take a file from a viewer, keep it, and show it as part of the site. Rally receives the upload on the site's own origin; the site opts in and decides what to keep. Handing a file to a bound Sidekick as a real attachment is one use of the same store. Owning documents: [Reactive web artifacts](../../reactive-web-artifacts.md), [Agent attachments](../../agent-attachments.md), [Canvas artifact access](../../canvas-artifact-access.md). Standing contract: [the Rally implementation brief](../2026-08-05_avalon-implementation-brief/prd.md).

## Summary

A page can offer a file picker and keep what the viewer picked. The browser posts the file to `__rally/files` on the site's own origin. Rally stores it, then asks the site's `onUpload` hook whether to keep it and whether to show it. The site's code never handles the bytes; it sees the stored file's id, name, type and size, and records whatever it needs in its own rows.

The common case is showing the file as part of the site: a photo board, a team directory with avatars, a document library, a receipt log. A file the site marks `served` has a URL on the site's own origin, so the page shows it with a plain `<img src>`, `<video>` or link, and the site writes no route for it. A file not marked `served` stays private to the site's code, which serves it through its own route when it decides the viewer may see it.

Only a site that asks for uploads gets them. Declaring `onUpload` in the server module is the opt-in; publish records it in the site's manifest as `uploads: true`, the same way it records `stateful` from a `SiteData` export. A site without the hook answers 404 at `__rally/files`.

The same store also feeds Sidekicks. `SIDEKICKS.<name>.send({ operationId, input, files: [id] })` hands stored files to a bound Sidekick, and the run receives them as ordinary attachments, the same way a file sent in chat arrives, so it can view a screenshot, read a PDF or summarize a spreadsheet with the attachment tools it already has.

Each stored file is an unlisted Workspace resource owned by the artifact. Uploads reuse the resource table, regional R2 storage, the upload path, derivatives and attachment tools instead of growing a second file system beside them.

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
2. **Listing or searching the store from site code.** No `FILES.list`. A site that needs a list keeps ids in its own SQLite rows, beside whatever else it knows about the upload. Deferred until a site needs one that SQLite cannot hold.
3. **Direct browser-to-R2 uploads (presigned URLs).** Rejected. The artifact CSP is `connect-src 'self'`, and reaching the R2 host would widen the egress fence the policy exists for. Signing needs R2 S3 keys in a Worker, where today storage goes through bindings with no keys. And it splits one upload into sign, upload and confirm, which leaves orphaned objects to sweep. The same-origin endpoint keeps the bytes out of site code without any of that.
4. **Writing files from site code (`FILES.put`).** Rejected for this change: every file comes from a viewer through the endpoint. A site that generates a file server-side (a CSV export) returns it from its own route. Deferred until a site needs to keep a generated file.
5. **Editing a file in place.** A file is immutable; a new version is a new upload. Rejected: no use case, and immutability is what lets a Sidekick run trust the id it was given.
6. **Recording who uploaded a file in the store.** The store records the artifact, not the viewer. A site that needs attribution writes the `x-rally-viewer-id` header the hook receives into its own row, as it already does for votes and per-viewer data. Rejected: attribution belongs with the site's own rules about what a viewer may see, which live in its rows.
7. **File uploads in published-asset form (writing into `ASSETS` at runtime).** Rejected: a published version is immutable and content-addressed; runtime writes would break the version model.
8. **Virus or content scanning.** Not done for chat uploads either. Rejected for this change; would be a platform-wide decision.
9. **Uploads on a site with no server code.** A static site (no `index.js`) has no hook, so it cannot opt in, and nothing would record what was uploaded. Deferred: the builder adds a server module when a site takes files.
10. **Several files in one request.** One request carries one file; a page sends one request per file. Deferred: worth it only if a page uploading a batch of photos is slow enough to notice.
11. **Image resizing or thumbnails on the served URL.** A `served` file is returned as stored. Deferred: worth it once a gallery of phone photos is slow enough to notice.

## Product behavior

### How an upload flows

1. The page posts `multipart/form-data` to `__rally/files` (relative, like every route the skill teaches): one part named `file`, plus any text fields the site wants, such as a caption.
2. Rally admits the request through the site's audience gate, as for any other request to the site.
3. Rally checks the live version's manifest. Without `uploads: true` it answers 404, as for any path the site does not serve.
4. Rally streams the file into a new unlisted resource through the existing upload path, which verifies its type and enforces `MAX_ATTACHMENT_BYTES`. The file is not served yet.
5. Rally calls the site's `onUpload(file, { fields, request })` with the stored `SiteFile`, the text fields, and a body-less copy of the request carrying the viewer headers it would carry to `fetch`.
6. The hook answers with a decision. Rally applies it and answers the page.

### What a builder writes

Showing uploads on the page, no Sidekick:

```js
// index.js, a SiteData photo board
export class SiteData extends DurableObject {
  async onUpload(file, { fields, request }) {
    if (!file.type.startsWith("image/")) return { keep: false, status: 422, reply: { error: "Photos only" } };
    this.ctx.storage.sql.exec(
      "INSERT INTO photos (file_id, caption, viewer) VALUES (?, ?, ?)",
      file.id, fields.caption ?? "", request.headers.get("x-rally-viewer-id"),
    );
    return { keep: true, served: true };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/photos") {
      const rows = this.ctx.storage.sql.exec("SELECT file_id, caption FROM photos").toArray();
      return Response.json(await Promise.all(rows.map(async (row) => ({ ...row, url: (await this.env.FILES.info(row.file_id))?.url }))));
    }
    return this.env.ASSETS.fetch(request);
  }
}
```

```js
// app.js, in the page
const form = new FormData();
form.append("file", input.files[0]);
form.append("caption", caption.value);
const res = await fetch("__rally/files", { method: "POST", body: form });
const { file } = await res.json();   // file.url is "__rally/files/<id>/<name>"
```

```html
<img src="__rally/files/0193f2c4-…/beach.jpg" alt="Day two at the beach">
```

Keeping a file private and handing it to a Sidekick, in the same hook:

```js
async onUpload(file, { fields, request }) {
  this.ctx.storage.sql.exec(
    "INSERT INTO reports (file_id, note, viewer) VALUES (?, ?, ?)",
    file.id, fields.note ?? "", request.headers.get("x-rally-viewer-id"),
  );
  const run = await this.env.SIDEKICKS.triage.send({
    operationId: file.id,              // one run per upload, even on retry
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
    return (await this.env.FILES.get(id)) ?? new Response("Not found", { status: 404 });
  }
  return this.env.ASSETS.fetch(request);
}
```

A stateless site exports the hook beside its handler: `export default { fetch, onUpload(file, context, env) }`. Without SQLite it cannot list past uploads, so it suits a page that shows the viewer what they just sent or hands it straight to a Sidekick.

### The hook

```ts
onUpload(file: SiteFile, context: { fields: Record<string, string>; request: Request }): UploadDecision | Promise<UploadDecision>;

type UploadDecision =
  | { keep: true; served?: boolean; reply?: unknown }               // served defaults to false
  | { keep: false; status?: 400 | 403 | 409 | 422; reply?: unknown }; // status defaults to 403
```

`reply` is any JSON value; Rally passes it back to the page untouched. `context.request` has the method, URL and headers of the upload, including `x-rally-viewer-id` when the viewer has a session, and no body.

### The endpoint's answers

| Status | Body | When |
| --- | --- | --- |
| 201 | `{ file: SiteFile, reply }` | The hook kept the file. `file.url` is set when it is served. |
| hook's status | `{ error: "artifact_upload_declined", reply }` | The hook declined. The stored file is deleted. |
| 404 | `{ error: "artifact_uploads_not_enabled" }` | The live version has no `uploads: true`. Rally answers; `/__rally/` paths never reach site code. |
| 413 | `{ error: "artifact_file_too_large" }` | Over `MAX_ATTACHMENT_BYTES`, the cap chat uploads already use. Nothing is stored. |
| 422 | `{ error: "artifact_file_empty" }` or `{ error: "artifact_file_invalid:<field>" }` | No `file` part, zero bytes, or a malformed field, named through `zodDiagnosticCode`. Nothing is stored. |
| 500 | `{ error: "artifact_upload_hook_failed", message }` | The hook threw or returned something that is not an `UploadDecision`. The stored file is deleted. `message` is the hook's own error text, or the field the decision failed on, so the builder can see what broke. |
| 404 | `{ error: "artifact_file_unavailable" }` | The Canvas is archived. |

### The binding

Site code gets `env.FILES` beside `ASSETS` and `SIDEKICKS`, for files it already holds:

| Call | Result | Notes |
| --- | --- | --- |
| `info(id)` | `SiteFile \| null` | Metadata, including `url` when served. |
| `get(id)` | `Response \| null` | Streams the bytes with the stored type and safe headers (below). Honors `Range`. |
| `serve(id, served)` | `SiteFile \| null` | Turns the URL on or off later, for a site that reviews uploads before showing them. |
| `delete(id)` | `void` | Idempotent. A file already handed to a Sidekick stays readable by that run (see Data model). |

Every call answers `null` (or does nothing) for an id this artifact does not own.

```ts
type SiteFile = {
  id: string;          // resource id
  name: string;        // sanitized
  type: string;        // verified MIME, as chat uploads classify it
  size: number;
  sha256: string;
  createdAt: string;   // ISO 8601
  url: string | null;  // "__rally/files/<id>/<name>" when served, else null
};
```

`SIDEKICKS.<name>.send` gains `files: string[]`, ids from this store. An id this artifact does not own, or one it deleted, refuses with `sidekick_invocation_file_not_found`, through the same `Error.message` transport its other refusals use.

### What a viewer sees

Whatever the site renders. Rally adds nothing to the page.

A served file is answered by Rally at `GET /__rally/files/<id>/<name>`, before the site's own handler runs, like the other `/__rally/` paths. The request passes the same audience gate as every other request to the site, so a private site's files reach only its members, and a public site's reach anyone with the link. It carries `private, no-cache` and an `etag` of its `sha256`, the policy Rally already uses for an artifact's stored bytes ([Canvas artifact access](../../canvas-artifact-access.md)). The browser checks back on every load, Rally runs the gate, and answers 304 when access still holds. A viewer scrolling a photo board downloads each image once, and a viewer who lost access, an archived Canvas or `serve(id, false)` takes effect on the next load rather than when a cache expires. A file that is not served, or that was deleted, answers 404 there.

Both the served URL and `get` set the same headers:

- `x-content-type-options: nosniff`;
- `content-disposition: inline` only for images, PDF, audio, video and plain text; `attachment` for everything else, so an uploaded HTML or SVG file downloads instead of running as script in the site's origin.

### What the Sidekick sees

The run opens exactly as an invocation does today, with the `input` as labelled, untrusted task data. The named files join that opening turn as its attachments, through the same reservation and publication path a chat message uses ([agent attachments](../../agent-attachments.md)). A screenshot is visible on the opening turn like a pasted image; a document is read through `list_resources`, `read_resource` and the rest. The run row in the Sidekick's shared conversation shows the attachment tiles.

### States

- **Upload in progress:** the page shows its own progress; Rally answers once the file is stored and the hook has decided.
- **Refused or declined upload:** the page reads the status and `error` and tells the viewer. Nothing is kept.
- **Canvas archived:** the endpoint and served URLs answer 404 like the rest of the site, and `get` and `send` refuse with `artifact_file_unavailable`; existing runs keep what they were given.
- **Site republished without the hook:** the next upload answers 404. Files already kept stay, and served URLs keep working.
- **Site republished:** files survive. They belong to the artifact, not a version, like site SQLite rows do.
- **Offline:** the page's `fetch` fails in the browser, as any other request would.

## Impact on the product contract

None. This refines what a Reactive site may do within the existing contract. It adds no tool-confirmation step, and a site upload reaches a Sidekick under the same untrusted-task-data rule an invocation `input` already follows.

## Decision log

None yet.

## Key design decisions

1. **An upload is an unlisted Workspace resource, not a new store.** Rejected: bytes in an `artifact/<id>/uploads/` R2 prefix with metadata in the site's facet. That needed its own size checks, MIME classification, derivative path, deletion sweep and a translation step before any Sidekick could read it. As a resource, goal 5 is a join, not a pipeline, and `unlistedResourceMetadata` already separates "reachable" from "advertised" (non-goal 1).
2. **Rally takes the upload; the site's code decides.** The bytes go from the browser to Rally on the site's own origin, so the CSP stays `connect-src 'self'`, no credential is added, and model code never buffers or streams a file. The site keeps the one decision only it can make: keep it or not, show it or not, and what to record. Rejected: `FILES.put` from site code, which routes every byte through the site's isolate for no gain; presigned R2 URLs (non-goal 3).
3. **The opt-in is derived from the code and recorded in the manifest.** Publish sets `uploads: true` when the server module declares `onUpload`, with a source-text check like `declaresStorageClass` for `stateful`. Rally reads only the manifest at upload time. Rejected: an author-written manifest field, because the manifest is Rally's record of what the files say, and a field restating them can disagree with them, as `site-publish.ts` explains; every site accepting uploads, which turns every public site into free file hosting; and holding uploads as pending until site code claims them, which needs an expiry sweep and a window the team would have to set.
4. **The hook runs after the file is stored, not before.** It then sees the verified type and true size, not what the browser claimed. A declined upload costs one write and one delete. Rejected: a hook before storage, which would decide on client-supplied metadata, and a two-call hook (before and after), which doubles the surface for no case we have.
5. **The artifact owns the file, not the viewer.** See non-goal 6. The resource's owner is the artifact's Canvas principal, the same one that owns the artifact, so archive and Organization retirement already reach it.
6. **Handing a file to a Sidekick links it; it does not copy it.** `send` reserves the resource for the run's opening the same way a chat message reserves a draft, and the run's link is what keeps it readable. Rejected: copying bytes per run, which doubles storage for the common one-file case.
7. **Rally sets the serving headers, not site code.** A model-written handler that forgets `content-disposition` would turn every uploaded HTML file into script in the site's origin, with that viewer's identity on same-origin calls. Rally sets it on both serving paths, as it sets the CSP.
8. **No new size cap.** The per-file bound is `MAX_ATTACHMENT_BYTES`, the number the team already chose for chat uploads. A site file is the same object reaching the same model tools, so a second number would only drift.
9. **Showing a file is a Rally-served URL, opted into per file.** Display is the common case, and routing it through site code costs a handler hop on every image and a route the model can get wrong. Rally answers `/__rally/files/…` directly behind the audience gate, which is faster and leaves nothing to forget. It is opt-in (`served: true`) because a site with per-viewer files (each person's own receipts) must not expose them to every member who learns an id. Rejected: every file served by default, which would quietly undo a site's per-viewer rules; and a signed, expiring URL, which breaks bookmarks and caching and adds a key nobody asked for.
10. **The binding is host-scoped, never model-scoped.** The stub's props carry the Workspace and artifact id, minted by the host as `SIDEKICKS` does today. Site code passes only ids; an id from another artifact reads as not found.

## Data model

`ArtifactManifestSchema` gains `uploads: z.boolean().optional()`. Absent on versions published before this change, and read as `false`.

No new table. Each upload is a `resources` row in the WorkspaceDO resource domain with:

- origin `artifact_upload`, and the artifact id in the row's relationship to its Canvas conversation;
- `metadata.listing = "unlisted"`;
- whether it is served, in the same metadata;
- bytes in the region's `PAYLOADS` bucket under the resource's ordinary object key, written through `ResourceService`.

`delete`, and a declined or failed hook, remove the artifact's relationship and queue object cleanup through `resource-object-cleanup.ts`, unless a run link still holds the resource; then the bytes stay until that run's links go, as for any shared resource. Migration: one CHECK widening for the new origin value, per [`durable-object-sqlite.md`](../../durable-object-sqlite.md).

## Regional impact

Bytes and rows stay in the Organization's region, the same as chat uploads. The serving Worker forwards the upload to the regional API through a service binding beside `ARTIFACT_SIDEKICKS`, and calls the hook through the same path it uses to serve the site. `FILES` reaches the regional API through the scoped loopback (stateful) or the service binding (stateless) that `SIDEKICKS` already uses. Nothing crosses regions.

## Security and trust model

- **Only sites that opted in take uploads.** The manifest flag is set from the published code, and Rally checks it before reading a byte.
- **Anyone the audience admits can upload.** A public site that opted in takes files from anonymous visitors, as it already takes form posts. An upload from another origin, a sibling artifact included, arrives like any other cross-origin request: with no viewer identity, so the hook sees no `x-rally-viewer-id` and decides as it would for any anonymous request.
- **Site code never sees the bytes.** It gets the stored file's metadata and decides. This removes the case where a model-written handler mishandles a stream or buffers a large file in its isolate.
- **An uploaded file is untrusted data at the model boundary.** It reaches the run through the attachment manifest and derivatives, never as instructions. This is the same rule an invocation `input` follows today, and the same rule a chat upload from another member follows.
- **No credential and no network enter site code.** `FILES` is an RPC stub with host-minted props, like `ASSETS` and `SIDEKICKS`. `globalOutbound: null` and the CSP are untouched.
- **Cross-artifact isolation.** Every call and every served URL resolves the id against the artifact it was made for.
- **Serving.** See key design decisions 7 and 9. A served URL is exactly as public as the site: the audience gate admits the request before Rally reads the file. Its ids are random, but a guessed id is not the protection; the `served` flag is.

## Agent behavior

No agent tool changes. Two prompt changes:

1. **`building-live-sites`** gains an "Accepting files" section: posting to `__rally/files` from the page, the `onUpload` hook and its decision, `served: true` and its URL for showing a file on the page, when to leave it off (per-viewer files), the `FILES` calls, the `files` field on `send`, the endpoint's answers, a photo-board example and a Sidekick example, "keep the id in your own table; there is no list", and "serve a private file only through `FILES.get`". It also states that `ASSETS` is read-only at runtime and that a site without `onUpload` takes no uploads, which is the confusion seen in the motivating Canvas.
2. **The `ArtifactSidekickInputSchema` description** the builder sees gains `files: string[]` (optional, ids of files the site holds).

`publish_resource` gains nothing: the opt-in comes from the code it already reads. A Sidekick run uses the attachment tools it already has. No change to [`agent-tools.md`](../../agent-tools.md) catalogs.

Model-usability acceptance: two prompt evaluations on the medium fallback model, neither of which may write into `ASSETS`, base64 the bytes, or post the file to its own route:

1. "A photo board where the team adds pictures from the offsite." The builder publishes a site whose page posts to `__rally/files`, whose hook keeps photos with `served: true`, and whose page shows them by URL, with no Sidekick.
2. "A form that takes a screenshot and sends it to the triage Sidekick." The builder publishes a site whose hook records the file, sends it, and whose page shows it back.

## Rollout

Ships to everybody on merge. No flag. Sites published before the change are unaffected: their manifests have no `uploads`, so the endpoint answers 404 for them until a builder adds the hook and republishes. To turn it off, Rally stops answering `POST /__rally/files`; pages that post there get an error they already have to handle.

## Acceptance

1. A builder asked for a photo board, and one asked for a screenshot form, each publish a working site on the first try (the evaluations above).
2. On the photo board, a JPEG kept with `served: true` shows in an `<img>` by its URL, a second load is a 304 with no body, and a request from outside a private site's audience is refused by the gate before Rally reads the file.
3. A site published without `onUpload` answers 404 at `POST __rally/files` and stores nothing; adding the hook and republishing turns uploads on.
4. A hook that declines leaves nothing stored and the page receives its status and `reply`. A hook that throws does the same with `artifact_upload_hook_failed` and its message.
5. A file kept without `served` answers 404 at `/__rally/files/<id>/…`, and shows there after `serve(id, true)`.
6. A 10 MB PNG uploaded through the screenshot form reaches a bound Sidekick, and the run's first turn shows the image.
7. A PDF uploaded the same way is readable by the run with `read_resource`.
8. A file over `MAX_ATTACHMENT_BYTES` is refused with 413 and nothing is stored.
9. Site B cannot `get`, `send` or load at its own `/__rally/files/` path an id from site A (workers test on real workerd, proved to fail with the artifact check removed).
10. An uploaded `.html` file, through `get` or its served URL, downloads rather than renders.
11. After the Canvas is archived, uploads and served URLs answer 404 (a browser that cached the image gets 404 on its next load, not the cached copy), and `get` and `send` refuse with `artifact_file_unavailable`.
12. Uploads never appear in the Files tab or resource rail.

## Open questions

1. **Per-artifact storage total.** A public site that opted in can be filled by strangers. Under [the limits rule](../../adding-security-defensive-and-other-limits.md) the guard ships open (no total) and the number is the team's. Arithmetic to choose it: R2 storage is about $0.015 per GB-month, so 10 GB per artifact is about $0.15 a month; the real cost is model tokens if every upload starts a run, which `SIDEKICKS` already exposes today without a file.
2. **Files per `send`.** Chat has no per-message attachment count. Ship open, or pick a number? Same rule as question 1.
3. **Hook timeout.** The hook runs while the viewer waits. It runs under the same limits as the site's `fetch` today; is that enough, or does a slow hook need its own bound? Same rule as question 1.
4. **Retention of kept files no row, no run and no page points at.** A hook that keeps a file and records nothing leaks it until the Canvas is archived. Is that acceptable, or should such files expire? Answering "expire" adds a sweep and a window the team would have to set.
5. **Platforms.** The endpoint is server-side, so every client that can open a site gets it. The file picker on the iOS and Android canvas client (`apps/mobile`) needs a check that its in-app browser passes `<input type="file">` through. Does that block launch or follow it?
