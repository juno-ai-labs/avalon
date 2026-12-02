# Artifact file store

> Created 2026-12-02.
>
> A Reactive site can take a file from a viewer, keep it, and show it as part of the site. Handing it to a bound Sidekick as a real attachment is one use of the same store. Owning documents: [Reactive web artifacts](../../reactive-web-artifacts.md), [Agent attachments](../../agent-attachments.md), [Canvas artifact access](../../canvas-artifact-access.md). Standing contract: [the Rally implementation brief](../2026-08-05_avalon-implementation-brief/prd.md).

## Summary

A site's server code gains one new binding, `env.FILES`, next to `ASSETS` and `SIDEKICKS`. A page can now offer a file picker and keep what the viewer picked. The common case is showing it as part of the site: a photo board, a team directory with avatars, a document library, a receipt log. A file stored as `served` has a URL on the site's own origin, so the page shows it with a plain `<img src>`, `<video>` or link, and the site writes no route for it. A file that is not `served` stays private to the site's code, which serves it through its own route when it decides the viewer may see it.

The same store also feeds Sidekicks. `SIDEKICKS.<name>.send({ operationId, input, files: [id] })` hands stored files to a bound Sidekick, and the run receives them as ordinary attachments, the same way a file sent in chat arrives, so it can view a screenshot, read a PDF or summarize a spreadsheet with the attachment tools it already has. A site that never calls a Sidekick uses the store all the same.

Each stored file is an unlisted Workspace resource owned by the artifact. That choice is the whole design: uploads reuse the resource table, regional R2 storage, derivatives, and attachment tools instead of growing a second file system beside them.

## Motivation

People ask Rally for sites that take files. Most want to show them: a photo board for an offsite, a team page where each person adds a headshot, a shared library of PDFs, an expense log that shows each receipt. Some also want a Sidekick to act on them: a bug-report form with a screenshot, an intake page that takes a CV. Today the builder cannot make either work, and it does not know that.

- A site's server code gets three things: read-only `ASSETS`, `SIDEKICKS`, and (for a site with `SiteData`) its own SQLite. Outbound `fetch` throws (`globalOutbound: null`). There is nowhere to put a file.
- SQLite is the only fallback. A Durable Object SQLite row or blob tops out at 2 MB, so a phone screenshot often does not fit, and anything larger needs hand-written chunking.
- Even a file that fits in SQLite needs a hand-written route to reach an `<img>`, with the right type and headers. Model-written routes get this wrong, and an uploaded HTML or SVG file served inline runs as script in the site's origin.
- `SIDEKICKS.send` takes JSON `input` checked against `MESSAGE_MAX_CHARACTERS` (100,000). A file can reach a Sidekick only as base64 inside that text, where it is untrusted task data, not an image the run can look at.
- [`building-live-sites`](../../../packages/skills/platform-skills/building-live-sites-skill.ts) says nothing about files. Asked for an upload, the builder confuses publish-time assets (which it can write) with runtime uploads (which have no home), and the conversation goes in circles. This was reported from a live Canvas on 2026-12-02.

Leaving it costs every site that needs a file: the builder either fails after several turns or ships a page that silently drops large files.

## Goals

1. A site's server code can store any file a viewer sent and get back a stable id, on both the stateless and the `SiteData` runtime paths, whether or not a Sidekick is ever involved.
2. A page can show a stored file as part of the site (an image, a video, a PDF, a download link) by URL, with no route code, to exactly the viewers the site's audience admits.
3. A site that needs finer control (per-viewer files) can keep a file private to its code and serve it through its own route.
4. A site can hand stored files to a bound Sidekick, and the run sees them as attachments with the same tools, limits and image handling as a chat upload.
5. A stored file obeys the artifact's lifecycle: it is unreachable once its Canvas is archived, and it is deleted with the Organization.
6. One site cannot read, serve or send another site's files.
7. The builder knows the binding exists and builds a working upload on its first attempt, for display and for Sidekick handoff alike.

## Non-goals

1. **Showing site uploads in the Files tab or the resource rail.** They are unlisted resources. A site can receive thousands of files from strangers; listing them would bury the Canvas's own files. Deferred: a site can still attach a chosen file to its Canvas through a Sidekick run.
2. **Listing or searching the store from site code.** No `FILES.list`. A site that needs a list keeps ids in its own SQLite rows, beside whatever else it knows about the upload. Deferred until a site needs one that SQLite cannot hold.
3. **Direct browser-to-R2 uploads (presigned URLs).** Bytes pass through the site's handler. Deferred: worth it only if Worker request limits bite.
4. **Editing a file in place.** A file is immutable; a new version is a new `put`. Rejected: no use case, and immutability is what lets a Sidekick run trust the id it was given.
5. **Recording who uploaded a file in the store.** The store records the artifact, not the viewer. A site that needs attribution writes the `x-rally-viewer-id` header into its own row, as it already does for votes and per-viewer data. Rejected: the binding outlives any one request, so the host could only take the viewer from site code, which is model-authored and could name anyone.
6. **File uploads in published-asset form (writing into `ASSETS` at runtime).** Rejected: a published version is immutable and content-addressed; runtime writes would break the version model.
7. **Virus or content scanning.** Not done for chat uploads either. Rejected for this change; would be a platform-wide decision.
8. **Uploads on a site with no server code.** A static site (no `index.js`) has nowhere to record what was uploaded, so a Rally-owned upload endpoint would store files nobody can find again. Deferred: the builder adds a server module when a site takes files.
9. **Image resizing or thumbnails on the served URL.** A `served` file is returned as stored. Deferred: worth it once a gallery of phone photos is slow enough to notice.

## Product behavior

### What a builder writes

Showing uploads on the page, no Sidekick:

```js
// index.js, a SiteData photo board
async fetch(request) {
  const url = new URL(request.url);
  if (url.pathname === "/api/photos" && request.method === "POST") {
    const form = await request.formData();
    const photo = await this.env.FILES.put(form.get("photo"), { served: true });
    this.ctx.storage.sql.exec(
      "INSERT INTO photos (url, caption, viewer) VALUES (?, ?, ?)",
      photo.url, form.get("caption"), request.headers.get("x-rally-viewer-id"),
    );
    return Response.json(photo, { status: 201 });
  }
  if (url.pathname === "/api/photos") {
    return Response.json(this.ctx.storage.sql.exec("SELECT url, caption FROM photos").toArray());
  }
  return this.env.ASSETS.fetch(request);
}
```

```html
<!-- the page renders each row as -->
<img src="__rally/files/0193f2c4-…/beach.jpg" alt="Day two at the beach">
```

Keeping a file private to the site's code and handing it to a Sidekick:

```js
// index.js, a SiteData site
async fetch(request) {
  const url = new URL(request.url);
  if (url.pathname === "/api/reports" && request.method === "POST") {
    const form = await request.formData();
    const shot = form.get("screenshot");                 // a File
    const file = await this.env.FILES.put(shot);         // { id, name, type, size, sha256 }
    this.ctx.storage.sql.exec(
      "INSERT INTO reports (file_id, note, viewer) VALUES (?, ?, ?)",
      file.id, form.get("note"), request.headers.get("x-rally-viewer-id"),
    );
    const run = await this.env.SIDEKICKS.triage.send({
      operationId: crypto.randomUUID(),
      input: { note: form.get("note") },
      files: [file.id],
    });
    return Response.json({ fileId: file.id, runId: run.runId }, { status: 202 });
  }
  if (url.pathname.startsWith("/api/files/")) {
    return (await this.env.FILES.get(url.pathname.slice(11)))
      ?? new Response("Not found", { status: 404 });
  }
  return this.env.ASSETS.fetch(request);
}
```

A stateless site writes the same calls against `env.FILES`. Without SQLite it cannot list past uploads, so it suits a page that shows the viewer what they just sent or hands it straight to a Sidekick.

### The binding

| Call | Result | Notes |
| --- | --- | --- |
| `put(body, options?)` | `SiteFile` | `body` is a `File`, `Blob`, `ArrayBuffer` or `ReadableStream`. `options.name` and `options.type` override a `File`'s own. `options.served` (default `false`) gives the file a URL on the site. |
| `serve(id, served)` | `SiteFile \| null` | Turns the URL on or off later, for a site that reviews uploads before showing them. |
| `get(id)` | `Response \| null` | Streams the bytes with the stored type and safe headers (below). `null` for an id this artifact does not own. Honors `Range`. |
| `info(id)` | `SiteFile \| null` | Metadata only. |
| `delete(id)` | `void` | Idempotent. A file already handed to a Sidekick stays readable by that run (see Data model). |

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

The `url` is relative, like every route the skill teaches, so it works on the artifact host and under a version mount alike.

Refusals arrive as `Error.message` codes, the transport site code already reads for `SIDEKICKS`:

| Code | When |
| --- | --- |
| `artifact_file_empty` | Zero bytes. |
| `artifact_file_too_large` | Over `MAX_ATTACHMENT_BYTES`, the cap chat uploads already use. |
| `artifact_file_invalid:<field>` | A malformed argument, named through `zodDiagnosticCode`. |
| `artifact_file_unavailable` | The Canvas is archived or the site is not active. |
| `sidekick_invocation_file_not_found` | `send` named an id this artifact does not own, or one it deleted. |

### What a viewer sees

Whatever the site renders. Rally adds nothing to the page.

A `served` file is answered by Rally at `/__rally/files/<id>/<name>`, before the site's own handler runs, like the other `/__rally/` paths. The request passes the same audience gate as every other request to the site, so a private site's files reach only its members, and a public site's reach anyone with the link. The response is immutable, so it carries a long `cache-control` and an `etag` of its `sha256`; a viewer scrolling a photo board loads each image once. A file that is not `served`, or that was deleted, answers 404 there.

Both the reserved path and `get` set the same headers:

- `x-content-type-options: nosniff`;
- `content-disposition: inline` only for images, PDF, audio, video and plain text; `attachment` for everything else, so an uploaded HTML or SVG file downloads instead of running as script in the site's origin.

### What the Sidekick sees

The run opens exactly as an invocation does today, with the `input` as labelled, untrusted task data. The named files join that opening turn as its attachments, through the same reservation and publication path a chat message uses ([agent attachments](../../agent-attachments.md)). A screenshot is visible on the opening turn like a pasted image; a document is read through `list_resources`, `read_resource` and the rest. The run row in the Sidekick's shared conversation shows the attachment tiles.

### States

- **Empty or failed upload:** the site's handler catches the refusal code and answers its own page. Nothing is stored on a refusal.
- **Canvas archived:** `put`, `get` and `send` refuse with `artifact_file_unavailable`, and served URLs answer 404 like the rest of the site; existing runs keep what they were given.
- **Loading:** a served image loads like any other image on the page; the site shows whatever placeholder it chooses.
- **Site republished:** files survive. They belong to the artifact, not a version, like site SQLite rows do.
- **Offline:** N/A. The binding runs server-side.

## Impact on the product contract

None. This refines what a Reactive site may do within the existing contract. It adds no tool-confirmation step, and a site upload reaches a Sidekick under the same untrusted-task-data rule an invocation `input` already follows.

## Decision log

None yet.

## Key design decisions

1. **An upload is an unlisted Workspace resource, not a new store.** Rejected: bytes in an `artifact/<id>/uploads/` R2 prefix with metadata in the site's facet. That needed its own size checks, MIME classification, derivative path, deletion sweep and a translation step before any Sidekick could read it. As a resource, goal 4 is a join, not a pipeline, and `unlistedResourceMetadata` already separates "reachable" from "advertised" (non-goal 1).
2. **The artifact owns the file, not the viewer.** See non-goal 5. The resource's owner is the artifact's Canvas principal, the same one that owns the artifact, so archive and Organization retirement already reach it.
3. **Handing a file to a Sidekick links it; it does not copy it.** `send` reserves the resource for the run's opening the same way a chat message reserves a draft, and the run's link is what keeps it readable. Rejected: copying bytes per run, which doubles storage for the common one-file case.
4. **`get` sets the disposition, not site code.** A model-written handler that forgets `content-disposition` would turn every uploaded HTML file into script in the site's origin, with that viewer's identity on same-origin calls. Rally sets it, as it sets the CSP.
5. **No new size cap.** The per-file bound is `MAX_ATTACHMENT_BYTES`, the number the team already chose for chat uploads. A site file is the same object reaching the same model tools, so a second number would only drift.
6. **The binding is host-scoped, never model-scoped.** The stub's props carry the Workspace and artifact id, minted by the host as `SIDEKICKS` does today. Site code passes only bytes and ids; an id from another artifact reads as not found.
7. **Showing a file is a Rally-served URL, opted into per file.** Display is the common case, and routing it through site code costs a handler hop on every image and a route the model can get wrong. Rally answers `/__rally/files/…` directly behind the audience gate, which is faster and leaves nothing to forget. It is opt-in (`served: true`) because a site with per-viewer files (each person's own receipts) must not expose them to every member who learns an id. Rejected: every file served by default, which would quietly undo a site's per-viewer rules; and a signed, expiring URL, which breaks bookmarks and caching and adds a key nobody asked for.

## Data model

No new table. Each upload is a `resources` row in the WorkspaceDO resource domain with:

- origin `artifact_upload`, and the artifact id in the row's relationship to its Canvas conversation;
- `metadata.listing = "unlisted"`;
- bytes in the region's `PAYLOADS` bucket under the resource's ordinary object key, written through `ResourceService`.

`delete` removes the artifact's relationship and queues object cleanup through `resource-object-cleanup.ts`, unless a run link still holds the resource; then the bytes stay until that run's links go, as for any shared resource. Migration: one CHECK widening for the new origin value, per [`durable-object-sqlite.md`](../../durable-object-sqlite.md).

## Regional impact

Bytes and rows stay in the Organization's region, the same as chat uploads. The binding calls the regional API through the scoped loopback (stateful) or the service binding (stateless) that `SIDEKICKS` already uses. Nothing crosses regions.

## Security and trust model

- **Anyone the audience admits can upload.** A public site takes files from anonymous visitors, as it already takes form posts. Rally does not add a sign-in gate; the skill keeps teaching that a site checks the viewer header only where it needs to know who acts.
- **An uploaded file is untrusted data at the model boundary.** It reaches the run through the attachment manifest and derivatives, never as instructions. This is the same rule an invocation `input` follows today, and the same rule a chat upload from another member follows.
- **No credential and no network enter site code.** `FILES` is an RPC stub with host-minted props, like `ASSETS` and `SIDEKICKS`. `globalOutbound: null` and the CSP are untouched.
- **Cross-artifact isolation.** Every call resolves the id against the stub's artifact. A sibling artifact can send a request to this site, but only anonymously, and only this site's own code decides what it does with it.
- **Serving.** See key design decisions 4 and 7. A served URL is exactly as public as the site: the audience gate admits the request before Rally reads the file. Its ids are random, but a guessed id is not the protection; the `served` flag is.

## Agent behavior

No agent tool changes. Two prompt changes:

1. **`building-live-sites`** gains an "Accepting files" section: the calls, `served: true` and its URL for showing a file on the page, when to leave it off (per-viewer files), the `files` field on `send`, the refusal codes, a photo-board example and a Sidekick example, "keep the id or URL in your own table; there is no list", and "serve a private file only through `FILES.get`". It also states that `ASSETS` is read-only at runtime, which is the exact confusion seen in the motivating Canvas.
2. **The `ArtifactSidekickInputSchema` description** the builder sees gains `files: string[]` (optional, ids from `FILES.put`).

A Sidekick run uses the attachment tools it already has. No change to [`agent-tools.md`](../../agent-tools.md) catalogs.

Model-usability acceptance: two prompt evaluations on the medium fallback model, neither of which may write into `ASSETS` or base64 the bytes:

1. "A photo board where the team adds pictures from the offsite." The builder publishes a site that stores each photo with `served: true` and shows it by its URL, with no Sidekick.
2. "A form that takes a screenshot and sends it to the triage Sidekick." The builder publishes a site that stores the file, sends it, and shows it back.

## Rollout

Ships to everybody on merge. No flag. Sites published before the change are unaffected: the binding is present but unused until a builder writes code against it. To turn it off, remove the `FILES` binding from both runtime paths; `put` then throws in site code and the site's own error handling answers.

## Acceptance

1. A builder asked for a photo board, and one asked for a screenshot form, each publish a working site on the first try (the evaluations above).
2. On the photo board, a JPEG stored with `served: true` shows in an `<img>` by its URL, a second load comes from cache, and a request from outside a private site's audience is refused by the gate before Rally reads the file.
3. A file stored without `served` answers 404 at `/__rally/files/<id>/…`, and shows there after `serve(id, true)`.
4. A 10 MB PNG uploaded through that site reaches a bound Sidekick, and the run's first turn shows the image.
5. A PDF uploaded the same way is readable by the run with `read_resource`.
6. A file over `MAX_ATTACHMENT_BYTES` is refused with `artifact_file_too_large` and nothing is stored.
7. Site B cannot `get`, `send` or load at its own `/__rally/files/` path an id from site A (workers test on real workerd, proved to fail with the artifact check removed).
8. An uploaded `.html` file, through `get` or its served URL, downloads rather than renders.
9. After the Canvas is archived, `get` and `send` refuse with `artifact_file_unavailable` and served URLs answer 404.
10. Uploads never appear in the Files tab or resource rail.

## Open questions

1. **Per-artifact storage total.** A public site can be filled by strangers. Under [the limits rule](../../adding-security-defensive-and-other-limits.md) the guard ships open (no total) and the number is the team's. Arithmetic to choose it: R2 storage is about $0.015 per GB-month, so 10 GB per artifact is about $0.15 a month; the real cost is model tokens if every upload starts a run, which `SIDEKICKS` already exposes today without a file.
2. **Files per `send`.** Chat has no per-message attachment count. Ship open, or pick a number? Same rule as question 1.
3. **Retention of files no row, no run and no page points at.** A site that stores files and never records the id leaks them until the Canvas is archived. Is that acceptable, or should unreferenced uploads expire? Answering "expire" adds a sweep and a window the team would have to set.
4. **Platforms.** The binding is server-side, so every client that can open a site gets it. The file picker on the iOS and Android canvas client (`apps/mobile`) needs a check that its in-app browser passes `<input type="file">` through. Does that block launch or follow it?
