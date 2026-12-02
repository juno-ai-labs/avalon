# Artifact file store

> Created 2026-12-02.
>
> A Reactive site takes a file from a viewer, keeps it, shows it, and hands it to a Sidekick as a real attachment. Owning documents: [Reactive web artifacts](../../reactive-web-artifacts.md), [Agent attachments](../../agent-attachments.md), [Canvas artifact access](../../canvas-artifact-access.md), [Automation lifecycle](../../automation-lifecycle.md), [Data model](../../data-model.md), [API Worker deployment](../../api-worker-deployment.md). Standing contract: [the Rally implementation brief](../2026-08-05_avalon-implementation-brief/prd.md).

## Summary

A page posts a viewer's file to `/__rally/files` on its own origin. Rally stores it as a Workspace resource and asks the site's `onUpload` hook whether to keep it and whether to show it. The hook usually hands it straight to a Sidekick with `SIDEKICKS.<name>.send({ operationId, input, files: [file.id] })`, and the run opens with the file as an ordinary attachment: an image the model sees, a PDF it reads with the attachment tools. A kept file can also be shown on the page by URL. Only a `SiteData` site that declares `onUpload` takes uploads; publish records that as `uploads: true` in the manifest.

The bytes and the canonical row live in the Organization's region like any chat upload. Serving stays local to the artifact: its `ArtifactHostDO` keeps a small index of the files it owns, so showing an image makes no call to the WorkspaceDO. A site owner sees and deletes uploads in a new "Uploaded files" list in the site's Stored data panel.

## Motivation

People ask Rally for sites that take files, and most want a Sidekick to act on them: a bug form with a screenshot for a triage Sidekick, an intake page that takes a CV, an expense log whose receipts a Sidekick files. Some also show them: a photo board, a team page of headshots. Today the builder cannot make either work, and it does not know that.

- Site code has read-only `ASSETS`, `SIDEKICKS` and its own SQLite; outbound `fetch` throws. SQLite caps a blob at 2 MB.
- `SIDEKICKS.send` takes JSON `input` capped at `MESSAGE_MAX_CHARACTERS`, and a run's opening is text only (`invokeArtifact` in `hosted-sidekick.ts`). A file reaches a Sidekick only as base64 text, never as an image the run can look at.
- [`building-live-sites`](../../../packages/skills/platform-skills/building-live-sites-skill.ts) says nothing about files. Asked for an upload, the builder confused publish-time assets with runtime uploads and went in circles in a live Canvas on 2026-12-02.

## Goals

1. A page on a site that opted in uploads a file a viewer picks, and the site's hook gets a stable id for it.
2. The hook decides, per upload, whether to keep the file and whether to show it, with the viewer's identity when the request has one.
3. A site hands kept files to a bound Sidekick, and the run opens with them as attachments: images visible on its first turn, documents readable and listed, both surviving compaction, both shown as tiles on the run row.
4. A page shows a served file by URL, with no route code, to exactly the viewers the site's audience admits, without adding a cross-DO call to serving.
5. A site owner can see and delete any upload a site kept.
6. A site that did not opt in takes no uploads, and no site reads, serves or sends another site's files.
7. A kept file becomes unreachable when its Canvas is archived or its Organization retired.
8. The builder builds a working upload, with or without a Sidekick, on its first attempt.
9. Uploading, viewing and downloading work on day 1 in every client: the desktop app, the browser (Safari included), and the mobile app on iOS and Android.

## Non-goals

1. **Showing site uploads in the Files tab or the Canvas rail.** A public site can take thousands of files from strangers. A file appears in a Sidekick run it was sent to, and in the site's Uploaded files list. Deferred.
2. **Listing files from site code.** The site keeps ids and URLs in its own rows. Deferred until a site needs a list SQLite cannot hold.
3. **Presigned browser-to-R2 uploads.** Rejected: the CSP is `connect-src 'self'`, signing needs R2 keys in a Worker, and sign-upload-confirm leaves orphans to sweep.
4. **Writing files from site code (`FILES.put`) and changing `served` after the hook decides.** Every file comes from a viewer through the endpoint, and the hook's decision is final. Deferred until a site needs either.
5. **Uploads on a stateless or static site.** Only a `SiteData` site can opt in. Without SQLite a site cannot remember what it kept, so every file it did not send to a Sidekick would be lost. Deferred.
6. **Recording who uploaded a file.** The artifact owns the file. A site that needs attribution stores `x-rally-viewer-id` in its own row. Rejected: attribution belongs with the site's own rules.
7. **Several files per request, resizing, thumbnails, scanning.** Deferred; scanning would be a platform-wide decision.

## Product behavior

### Upload

1. The page sends `fetch("/__rally/files", { method: "POST", body: formData })` with one `file` part and any text fields. The path is root-absolute, so it resolves on nested pages and under a prior version's `<base>`. A native `<form>` post can arrive with `Origin: null` and lose the viewer's identity, so the skill teaches `fetch` only. An optional `uploadId` field (a UUID the page mints) makes a retry return the first result.
2. Rally admits the request through the audience gate. This is a new intercept: today only `open`, `redeem`, `sign-in` and `v<n>` under `/__rally/` are Rally's. A `refused` fetch-metadata verdict (a `POST` whose `Origin` is another origin) answers 403, as `/__rally/redeem` does; elsewhere on a site such a request reaches the handler anonymously.
3. Without `uploads: true` in the live manifest, 404. A `Content-Length` over `MAX_ATTACHMENT_BYTES` answers 413 before the body is read.
4. The serving Worker parses the multipart body once, verifies the type with `verifyAttachmentMimeType`, writes the bytes to its region's `PAYLOADS`, and asks the WorkspaceDO to create the row (see Data model). The file is buffered, as chat uploads are, not streamed.
5. Rally calls the hook once with the `SiteFile`, the text fields, and a body-less copy of the request carrying the viewer headers `fetch` would get. It is not retried.
6. On `keep: true`, Rally commits the row `attached` and writes the host index entry, then answers 201. On a decline or a failure it deletes the row and its bytes.

### The hook

```ts
// SiteData method
onUpload(file: SiteFile, context: { fields: Record<string, string>; request: Request }): UploadDecision | Promise<UploadDecision>;

type UploadDecision =
  | { keep: true; served?: boolean; reply?: unknown }       // served defaults to false
  | { keep: false; status?: 401 | 403; reply?: unknown };   // 401 for an action that needs a signed-in viewer

type SiteFile = { id: string; name: string; type: string; size: number; url: string }; // url: "/__rally/files/<id>/<encoded name>", answers once served
```

```js
async onUpload(file, { fields }) {
  const run = await this.env.SIDEKICKS.triage.send({ operationId: file.id, input: { note: fields.note ?? "" }, files: [file.id] });
  this.ctx.storage.sql.exec("INSERT INTO reports (file_id, url, note, run_id) VALUES (?, ?, ?, ?)", file.id, file.url, fields.note ?? "", run.runId);
  return { keep: true, served: true, reply: { runId: run.runId } };
}
```

The page checks `res.ok` before reading JSON: a gate refusal is HTML. To preview a file before upload it uses `FileReader` (a `data:` URL); the CSP has no `blob:`.

### Answers

| Status | Body | When |
| --- | --- | --- |
| 201 | `{ file: SiteFile, reply }` | Kept. |
| 401 / 403 | `{ error: "artifact_upload_declined", reply }` | The hook declined. |
| 403 | HTML | Refused by the gate or fetch metadata. |
| 404 | `{ error: "artifact_uploads_not_enabled" }` | No `uploads: true`. |
| 409 | `{ error: "artifact_upload_in_progress" }` | A retry with an `uploadId` whose first attempt has not finished. |
| 413 | `{ error: "artifact_file_too_large" }` | Over `MAX_ATTACHMENT_BYTES`. |
| 422 | `{ error: "artifact_file_empty" }` or `{ error: "artifact_file_missing" }` | Zero bytes, or no `file` part. Untrusted `fields` keys are never echoed. |
| 500 | `{ error: "artifact_upload_hook_failed" }` or `{ error: "artifact_upload_decision_invalid:<field>" }` | The hook threw, or returned something else (field via `zodDiagnosticCode`). The text goes to `recordError`, for an identified uploader only, as a failed `fetch` does. |

### Showing a file

Rally answers `GET /__rally/files/<id>/<name>` for a served file after the audience gate, from the host index and `PAYLOADS`, the way it serves a published file: `storedObjectResponse` and `withSecurityHeaders({ revalidate })`, which give the ETag, 304, `Range` and `private, no-cache`; a document navigation gets `no-store`. Rally adds `content-security-policy: sandbox`, and `content-disposition: inline` only for an exact allowlist (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `application/pdf`, `audio/mpeg`, `audio/mp4`, `video/mp4`, `video/webm`, `text/plain`); everything else downloads, SVG and every `+xml` type included. An unserved, deleted or unknown id answers 404, as does `/__rally/v<n>/__rally/files/…`.

This overrides one clause of [Reactive web artifacts](../../reactive-web-artifacts.md) ("Rally deliberately does not route around a handler that owns access control"): a served file skips the handler, by the handler's own decision at upload time.

Site code serves an unserved file itself through `env.FILES.get(id, request)`, which forwards `Range` and conditionals like `ASSETS.fetch(request)` and sets the same headers; `env.FILES.delete(id)` removes one. Both read the host index, so an id from another artifact is not found.

### Sending to a Sidekick

`send` gains `files: string[]`, empty by default and uncapped, as chat is. The WorkspaceDO checks each id is a kept upload whose `artifactId` is the invoking artifact, else `sidekick_invocation_file_not_found`. Admission links the files to the run's conversation and attaches them to its opening turn through the publication path a chat message's attachments take. Today the opening is a system row projected as text; this change makes it the run's trigger turn with an attachment manifest, so `buildAttachmentModelParts` gives the model the images on that turn. The links are ordinary listed links of the run's conversation, so `list_resources` shows the files and the compaction inventory keeps them. `SidekickRunRow` renders the opening's attachment tiles.

### Takedown

The site's Stored data panel (`site-resource-detail.tsx`) gains an "Uploaded files" list for anyone who can edit the Canvas: name, type, size, date, served, and the runs it was sent to, with delete. Delete removes the host index entry, so the site and its URL lose the file at once. If no run holds it, the row and bytes go too; if a run holds it, they stay as long as that run's conversation does, as any attachment would.

### Lifecycle

Files survive a republish. Republished without the hook, uploads answer 404 and kept files stay. An archived Canvas or a retired Organization makes every path unreachable through the gate and the retirement tombstone; neither deletes rows ([Workspace retirement](../../workspace-retirement.md): "Retirement is not deletion").

### On every client

A file that downloads has to download wherever the site runs. Today it does nothing in two places, and the launch fixes both.

- **Browser.** The site frame's `sandbox` lacks `allow-downloads`, so the browser drops the download. Both frames gain it: `ARTIFACT_FRAME_SANDBOX` in `site-resource-detail.tsx` and the mobile-layout frame in `apps/browser/src/mobile.tsx`. It lets any site start a download, not only of an upload; a site can already link anywhere, so this adds no new reach. Safari needs more than this; see the next section.
- **Desktop app.** The site runs in a main-process view, not a frame, and nothing handles its downloads, so Electron's default save dialog should apply. This is checked in a real window; if it fails, the view gains a `will-download` handler.
- **Mobile app, iOS.** The WebView ignores a response it cannot show unless the shell handles `onFileDownload`, which it does not today. The shell handles it: it fetches the file through the page, using a copy of `fetch` the app's existing before-content script keeps before site code runs, so the request carries the WebView's HttpOnly viewer cookie, which native code cannot read. The page passes the bytes to the shell in chunks, the shell writes them to the cache with `expo-file-system`, and React Native's `Share` opens the share sheet, from which the person saves to Files or opens another app. Both modules are already in the binary, so this ships over the air. A site that swaps its own `fetch` can only change what its own file looks like.
- **Mobile app, Android.** The WebView hands a download to the system download manager with its cookies, which saves to Downloads and shows a notification. The shell keeps that path; it is checked on a device.
- **Uploads on mobile.** A file input opens the system picker in both WebViews, and the camera and photo-library permissions are already declared. This is checked on a device for camera, photo library and Files.


### Protected sites in Safari

Today a protected site does not work in Safari's browser client at all, so neither do its uploads or downloads. Safari blocks every third-party cookie, the frame's partitioned viewer cookie included, so the frame stays signed out: a private site answers 401, and a site that admits anonymous visitors loads without the viewer, so its hook sees no `x-rally-viewer-id`. This launch fixes it for every protected site, using the Storage Access API, Safari's supported way for a frame to get its cookies after a person agrees.

1. **The bootstrap checks before it spends the ticket.** In a frame, the `/__rally/open` page, which every open already loads, tests whether the frame can keep a cookie: it writes a `SameSite=None; Secure; Partitioned` probe cookie and reads it back. If it stays, the page POSTs the ticket to redeem as today. If not, it calls `document.requestStorageAccess()` at once, which Safari grants without asking when the person already agreed. Chrome and Firefox take the first path with no added request. A browser check, not user-agent sniffing, decides. (Planned first as a framed `GET /__rally/redeem` page with one extra round trip; see the decision log.)
2. **Otherwise the page shows Continue.** A tap calls `document.requestStorageAccess()`, and Safari asks the person. On a grant the page POSTs the ticket, and the cookie is now the frame's to keep.
3. **The first time, Safari may refuse without asking.** Safari grants storage access only to a site the person has used as a top-level page in the last 30 days. If the request is rejected, the page asks the Rally app around the frame, by `postMessage`, to open the one-time window. The app, not the frame, opens `/__rally/access` on the artifact's own origin with `noopener`. It builds that URL from the frame address it set and ignores anything in the message but its type, so a site cannot choose where the window goes. The person taps Done there, which counts as that use, the window closes, and the frame asks again.
4. **One grant covers every artifact.** Every artifact is a subdomain of `rallyusercontent.com`, which is not a public suffix, so Safari treats them as one site. A grant for `rallyusercontent.com` under the app's site covers every artifact in that browser, and later frames get it without asking.
5. **The frame's sandbox grows by two tokens.** `requestStorageAccess` in a sandboxed frame needs `allow-storage-access-by-user-activation`; with `allow-downloads`, that is all. The frame gets neither `allow-popups` nor `allow-popups-to-escape-sandbox`: a window that escapes the sandbox keeps `opener`, so site script could send the viewer's Rally tab anywhere.

Nothing widens on the server. The cookie is set only on a same-origin redeem, the serving Worker still gives viewer identity only to a same-origin request or a top-level navigation, and a cross-site request still reaches the handler anonymous. Safari sends the cookie only to the frame it granted under the app's site.

None of this can be run in this repository's sandbox, whose WebKit build does not apply Safari's cookie rules. Three things are checked in Safari on macOS and iOS before the plan is final: that the frame's cookie, set after the grant, is sent on the site's later requests and navigations; that a new frame gets the remembered grant without a tap; that `/__rally/access` counts as the top-level use; and that the tap in the frame still lets the app open the window when the message arrives, since Safari blocks a window opened without a recent tap. If a new frame needs a tap every time, Continue appears once per open, and that is the fallback.

## Impact on the product contract

None. A site upload reaches a Sidekick under the same untrusted-task-data rule an invocation `input` follows, and no tool-confirmation step is added.

## Decision log

- **2026-12-02: Every browser pays the extra round trip on a framed open.** The requester kept the feature test over user-agent sniffing, which would spare Chrome but break when a browser changes its cookie rules. It goes against the low-latency goal, so it is recorded as a known limitation in the code and in [Canvas artifact access](../../canvas-artifact-access.md).
- **2026-12-02: Site uploads keep the chat attachment limit.** `MAX_ATTACHMENT_BYTES`, 25 MB by default, so most phone videos answer 413. The requester kept it rather than stream larger bodies.
- **2026-12-02: No storage cap per artifact.** The requester chose none. A public site that opted in can be filled by strangers; R2 costs about $0.015 per GB-month, so 10 GB is about $0.15 a month, and the larger exposure is runs, which `SIDEKICKS` already allows without a file.
- **2026-12-02: The builder evaluations must pass every run.** The requester set the bar at all runs, not a share.
- **2026-12-02: The browser client frame gains `allow-popups`.** Safari's one-time window needs it, and it lets any site open new tabs from the frame. The requester accepted that, since a site can already link anywhere. Reversed the same day; see the entry below.
- **2026-12-02: Protected sites work in Safari's browser client, through the Storage Access API, in this PRD.** The requester required Safari for uploads and downloads, which needs protected framed sites to work there at all. Rejected: opening protected sites in their own tab in Safari (loses the framed view), and serving framed artifacts under the app's own site (puts model-written code same-site with the app).
- **2026-12-02: Downloads work in every client on day 1, mobile included.** The requester ruled out launching with downloads broken in the browser frame or the mobile app. This replaced the open question about sandboxed frames.

### 2026-12-02 — A PDF upload is not sandboxed, and a downloaded type is sent as octet-stream

**Decided:** The CSP `sandbox` directive goes on every served upload except a PDF. A type outside the inline allowlist is sent as `application/octet-stream` with `attachment`, not under its own type.

**Why:** Chromium's PDF viewer refuses to show a sandboxed document, and a PDF is on the inline list because people expect to read it in place; a PDF cannot run script in the page's origin. Sending a download under its own type would let the serving Worker's HTML rewriting (the annotation script, social tags) treat an uploaded HTML file as a page.

**Changes:** Acceptance item 10 ("every file response carries `sandbox`") now excludes PDF. The file's recorded type is unchanged, so `SiteFile.type` and the Workspace row still say what it is. Shipped in the first implementing pull request.

### 2026-12-02 — The app opens Safari's one-time window; the frame gets no popup tokens

**Decided:** The site frame does not gain `allow-popups` or `allow-popups-to-escape-sandbox`. When Safari needs the one-time window, the framed redeem page asks the app by `postMessage`, and the app opens the fixed `/__rally/access` URL on the artifact's origin with `noopener`, ignoring any URL in the message.

**Why:** A security review of the merged PRD showed that `allow-popups-to-escape-sandbox` applies to site script too. After one click, site script can open a window outside the sandbox that keeps `opener` and set `opener.top.location`, sending the viewer's Rally tab to any page. Every publisher could do this to every viewer in the browser client. Rejected: keeping `allow-popups` without the escape token. That window would stay sandboxed and could not reach the Rally tab, but once the app opens the window the frame has no need for it. The earlier entry reasoned that "a site can already link anywhere", which is true of the frame but not of the Rally tab around it.

**Changes:** Step 3 and step 5 of "Protected sites in Safari", the Safari check list, and Rollout. The frame gains two sandbox tokens, not four. The app's message listener accepts the message only from that frame's `contentWindow`, as the annotation listener does. Safari must let the app open the window on the frame's tap; that joins the checks done in Safari before the plan is final.

### 2026-12-02 — The Safari check runs in the bootstrap page, with no added round trip

**Decided:** The cookie check and the first storage access request run in the `/__rally/open` bootstrap page before it posts the ticket. There is no framed `GET /__rally/redeem` page.

**Why:** The check needs only script in the frame, and the bootstrap page is already script in the frame on every open. The planned redeem page added one request to every framed open in every browser, which the requester accepted only as a known cost to be noted. Moving the check removes that cost, so there is nothing left to note as a round trip. What remains not great is in Safari: a Continue tap, and the first time the access window; [Canvas artifact access](../../canvas-artifact-access.md) lists it as a known limit.

**Changes:** Step 1 of "Protected sites in Safari". The Safari device checks are unchanged.

## Key design decisions

1. **The row is a Workspace resource; serving reads a host index.** Most uploads go to a Sidekick, and a Workspace resource is what a run attaches, reads, lists and keeps through compaction. But "no cross-DO call while serving" is recorded in [Canvas artifact access](../../canvas-artifact-access.md), so `ArtifactHostDO` keeps `(id, storage key, type, name, served)` for the files it owns and serving never leaves it. Rejected: host-only storage, which would copy each file into a resource at send time; and resource-only, which puts the WorkspaceDO on every image load.
2. **Rally takes the upload; the hook decides.** Bytes never pass through model code, the CSP stays `connect-src 'self'`, and the opt-in is derived from code like `stateful`, matching a definition rather than a mention. Rejected: an author-written manifest field, every site accepting uploads, and presigned URLs.
3. **Draft, then promote.** The row starts `draft` and is committed `attached` on keep. A crash between storing and deciding leaves a draft the existing 24-hour reaper removes, so no new sweep is needed.
4. **One bridge.** File creation and `send({ files })` go through the existing `ArtifactSidekickDispatcher` entrypoint, not a second service binding.

## Data model

- **`resources` row** (WorkspaceDO), created by a new RPC rather than `ResourceService.upload`, which needs a member: `provider = 'avalon_upload'`, so `requiresAttachment` keeps it unreadable except through a conversation it is attached to; `resource_type = 'artifact_upload'`; `uploaded_by_user_id` null; `metadata.artifactId`; `attachment_status` `draft`, then `attached`. Not linked to the Canvas, so no member reads it by id; a run it was sent to links it. Every by-id path checks the artifact belongs to the workspace and the file to the artifact.
- **`ArtifactHostDO` table** `uploaded_files(id, storage_key, type, name, size, served, upload_id, created_at)`, written on keep and on delete.
- **`ArtifactManifestSchema`** gains `uploads: z.boolean().optional()`; **`ArtifactSidekickInputSchema`** gains `files`. Both are `strictObject`.
- **`verifyAttachmentMimeType`** gains MP4/MOV, WebM and M4A signatures, so video classifies as video. HEIC stays a download.

No `resources` migration: `resource_type` is free text. The host table is an `ArtifactHostDO` SQLite migration.

## Security and trust model

- Only `SiteData` sites that declare `onUpload` take uploads, only from their own origin.
- Site code never sees the bytes; the uploader sees only codes, never hook text or its own field names.
- A file reaches a run as untrusted attachment data, never as instructions.
- A stored file cannot act as script: `sandbox`, `nosniff`, an exact inline allowlist.
- A served URL is as public as the site; the `served` flag, not the random id, protects an unserved file.
- Canvas editors can see and delete every upload, including a viewer's private ones; they author the site and can already read its rows.

## Agent behavior

No new tool. `building-live-sites` gains about twelve lines of firm rules (the endpoint, `fetch` only, `res.ok`, the hook, `served`, `files` on `send`, `ASSETS` is read-only at runtime, published files still live in the site's directory while viewer files go through the endpoint) plus an anti-pattern entry; the worked examples go in a skill resource so they do not load on every build. `ArtifactSidekickInputSchema` gets a `.describe()` naming `files`. The Sidekick wizard's save tool, whose `bindingName` description spells out `send({operationId,input})`, adds `files`. `publish_resource` reports `uploads` beside `stateful`, so a hook that was not detected is visible.

Evaluations on the medium fallback model, each scored as a pass rate over repeated runs: the screenshot-to-Sidekick form; the photo board; per-viewer receipts (kept unserved, served through `FILES.get` to their owner); a request that implies an upload on a static site (the builder adds `SiteData`). None may write into `ASSETS`, base64 bytes, or post to its own route.

## Rollout

Ships to everybody on merge, no flag. Deploy order follows the `assetStore` precedent: the API Worker, whose readers accept `uploads` and `files`, one deploy before the artifact Worker that writes and calls them ([API Worker deployment](../../api-worker-deployment.md)). Code that changes: `facet-host.ts` and `LOADER_ENTRY_SOURCE` in `asset-shim.ts` pass `FILES`; the serving Worker intercepts `/__rally/files`; `ArtifactSidekickDispatcher` gains the create and send paths; `invokeArtifact` and `SidekickRunRow` gain attachments. The browser frames gain `allow-downloads` and `allow-storage-access-by-user-activation`, the browser client opens `/__rally/access` when its frame asks, and the sentence in [Reactive web artifacts](../../reactive-web-artifacts.md) that names their `sandbox` value changes with them. The bootstrap's frame check and `/__rally/access` live in the serving Worker under the reserved `/__rally/` prefix, are documented in [Canvas artifact access](../../canvas-artifact-access.md), and can ship before uploads, since they fix every protected site. The mobile download path ships as an over-the-air update and must be live on the production channel before the artifact Worker opens the endpoint. If the device check finds it needs a native module after all, a store build goes first, and the endpoint waits for its approval. To turn it off, Rally stops answering `POST /__rally/files`.

## Acceptance

1. Every run of all four evaluations passes.
2. A screenshot (small PNG, under `MAX_MODEL_IMAGE_BYTES`) sent by the form opens a run whose first turn shows it, whose `list_resources` lists it after compaction, and whose run row shows its tile. A PDF is readable with `read_resource`.
3. A served JPEG shows on the root and a nested page, revalidates with 304, and is refused outside a private site's audience. Serving it makes no WorkspaceDO call (workers test).
4. A served MP4 plays in Safari; an unserved one plays through `FILES.get(id, request)` for its owner.
5. A cross-origin `POST`, a site without the hook, an oversized `Content-Length`, a missing file, a declining hook and a throwing hook each give their row of the table and store nothing; for an identified uploader the thrown text lands in the error log.
6. The hook sees `x-rally-viewer-id` for a signed-in same-origin upload and none for an anonymous one.
7. A retry with the same `uploadId` returns the first result and calls the hook once.
8. A kept file survives the 24-hour draft reaper; an upload whose hook never answered is reaped.
9. Site B cannot `get`, `delete`, `send` or load at its own URL an id from site A, and an Organization member outside a run cannot read an upload by id (workers tests, proved to fail with the check removed).
10. `.svg`, `.html` and an `+xml` upload download; every file response carries `sandbox`.
11. Deleting from the Uploaded files list makes the URL 404 at once and keeps the bytes for a run that holds them.
12. After archive or retirement, every path answers through the gate's neutral 404.
13. A downloadable file (a zip and an SVG) saves from a protected site in Chrome and Safari in the browser client, in the desktop app, on an iOS device through the share sheet and on an Android device to Downloads, each with the viewer signed in.
14. In Safari on macOS and iOS, a private site in the browser client loads signed in after one Continue (and the one-time window when Safari asks for it), its uploads reach the hook with `x-rally-viewer-id`, and a second artifact then opens signed in with no prompt. In Chrome, opening a framed site shows no Continue.
15. On iOS and Android devices, a site's file input uploads from the camera, the photo library and Files, and a served image, PDF and MP4 show inline.

## Open questions

None.
