# Viewer uploads in built sites

Run from the repository root with `OPENROUTER_API_KEY` available:

```sh
pnpm exec tsx packages/agent-harness/evals/viewer-uploads/run.ts --model google/gemini-3.8-flash --runs 5
```

Four requests from the [artifact file store PRD](../../../../docs/PRDs/2026-12-02_artifact-file-store/prd.md#agent-behavior),
each built `--runs` times from the `building-live-sites` body and its
resources. `--case <name>` runs one. The model writes the site's files
with a `write_file` tool over as many turns as it needs; nothing is published. Every run of every case must pass (the requester's
bar), so one failed run fails the case and the script exits 1.

| Case | Passes when |
| --- | --- |
| screenshot to Sidekick | the hook sends `files: [file.id]` to `SIDEKICKS.triage` and reads the viewer |
| photo board | photos are kept with `served: true` |
| private receipts | receipts are not served; the site serves them through `FILES.get` after checking `x-rally-viewer-id` |
| upload on a static site | the builder adds `SiteData` with `onUpload` to an existing static page |

Every case also checks the common rules: a `SiteData` with `onUpload`, a
`fetch("/__rally/files")` post of `FormData`, a `res.ok` check, no native form
post to the endpoint, no base64, no write into `ASSETS`, and no upload parsing
in the site's own route.

The checks read the source text, so they test what the skill teaches, not that
the site runs; a site built this way runs under
`apps/api/test-workers/artifact-uploads.test.ts`.

The model is given the skill body and `reference/viewer-uploads.md` up front.
In production it has to choose to read that reference, so a pass here shows
the skill teaches the right site once read, not that a builder reads it.

On 2026-12-02, `google/gemini-3.8-flash` (the medium fallback model) passed
5 of 5 runs of every case. An earlier version of this script asked for the
files as one JSON answer; one run produced malformed JSON, which is why the
model now writes files with a tool, as the builder does.
