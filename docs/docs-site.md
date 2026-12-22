# The documentation site

`apps/docs` is the public documentation for developers who build on Rally or
host it themselves, served at `https://rallywith.ai/docs/`. It holds the
guides, the API reference and the self-hosting section, each with `curl` and
every SDK. The Markdown in `docs/` is for people who work on Rally; this site
is what everyone else reads.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `apps/docs/content/**/*.md` | The pages. A page's path is its address. |
| `apps/docs/src/site.ts` | The navigation: tabs, sections, page order, and the languages. |
| `apps/docs/samples/<language>/` | The samples, one runnable program per task per language. |
| `apps/docs/src/build.ts` | `buildSite`: every page, the search index and the sitemap, and the checks that fail a build. |
| `apps/docs/src/markdown.ts` | Front matter, the site's additions to Markdown, and the plain Markdown export. |
| `apps/docs/src/reference.ts`, `fields.ts` | The API reference: fields and types from `packages/contracts/openapi.json`, their descriptions from `fields.ts`. |
| `apps/docs/src/page.ts` | The HTML around a page: header, sidebar, contents, footer. |
| `apps/docs/assets/` | `docs.css` and `docs.js`, sent as they are. |
| `apps/docs/src/mirrors.ts` | `pnpm docs:mirrors`. |
| `apps/docs/scripts/run-samples.mjs` | Runs the samples against the SDK test server. |

## How it works

`pnpm docs:site` writes static files into `apps/console/public/docs`, which
git ignores. The hosted platform serves that folder as Workers assets, so the
site has no server, domain or deploy of its own. The platform's `dev`, `build`
and `deploy` scripts generate it first, and a change under `apps/docs` starts
a platform deploy.

Pages load `/console.css` and then `docs.css`, so colours, buttons and the
theme choice are the console's. Every page reads without JavaScript, with the `curl` samples showing;
`docs.js` adds search, copy buttons, the language choice and the menu.

### Replicating a Markdown change

**A change to a Markdown file in this repository must be carried over to the
site in the same change.** Each page names the files it carries in its
`mirrors` front matter, and that is the only list. After editing a `.md` file:

1. Run `pnpm docs:mirrors`. It takes the Markdown changed since `main`, or the
   files you name, and prints the pages that carry each.
2. Update each page where the change affects what an outside developer does or
   sees. A changelog entry or an internal detail does not.
3. If no page carries a file that now says something an outside developer
   needs, add it to a page, and the file to that page's `mirrors`.

The page is written for its reader, not copied: leave out file paths,
decisions and internals.

### Writing a page

Add `content/<path>.md` and list it in `src/site.ts`. The front matter is
`title`, `description`, and optionally `label` (a shorter sidebar name),
`mirrors`, and for an endpoint `operation` and `sample`. The body is Markdown
with these additions:

| Write | To get |
| --- | --- |
| `@sample name` or `@sample name#region` | The sample in every language, in tabs. |
| `::: note`, `::: tip`, `::: warning`, closed by `:::` | A callout. |
| `::: cards` around a list of `[Title](url) text` | A grid of links. |
| A fence with `title="..."` | A titled code block. On an endpoint page, one titled `Response` sits beside the fields. |

### Samples

A sample is a whole program. Comments mark what a page shows:
`docs:start [region]` and `docs:end`. Regions of one name are joined, and a
file with no marks is shown whole. A new sample needs a file in every
language and an entry in `run-samples.mjs`.

### The API reference

An endpoint page takes its method, path, fields and types from the OpenAPI
document. When a schema changes, run `pnpm openapi`, then describe any new
field in `fields.ts`. The descriptions are there and not on the zod schemas
because the schemas are in both Workers, where every byte adds to a cold
start.

### Markdown for agents

Each page is also written as `<page>.md`, with its samples in every language.
"Copy as Markdown" copies it, and `llms.txt` links to these.

## Invariants

- **Every link, sample and field on the site exists.** `buildSite` throws on a
  broken link or anchor, a sample missing in one language, a page outside the
  navigation, an API operation with no page, a field with no description, a
  description with no field, and a `mirrors` path that is not a file. Guard:
  `apps/docs/test/build.test.ts`.
- **Every sample shown has run.** Guard: `run-samples.mjs`, in CI for all six
  languages.
- **The generated folder is never edited or committed.** The next build
  replaces it.

## Boundary

The site owns what outside developers read. It does not own the API's shape
(`packages/contracts`), the landing page and console
([hosted-platform.md](hosted-platform.md)), or how Rally works inside (the
rest of `docs/`). It keeps no copy of older versions.

## Failure modes and limits

- **A page is wrong but well formed.** No check compares a page's words with
  the document it mirrors. `pnpm docs:mirrors` says where to look, and a
  person or an agent has to read it. The JSON responses shown are also written
  by hand.
- **Prose code is not run.** Only `samples/` runs. Fences in a page, such as
  the self-hosting commands and the `createRallyServer` options, do not.
- **A failed build stops the platform's deploy**, because the site is
  generated first. The live site stays as it was.

## Testing

`pnpm --filter @rally/docs test` runs two things. `test/` builds the real site
and checks its output, then builds small broken sites and checks that each
fails naming the problem. `run-samples.mjs curl typescript` runs those samples
against the [SDK test server](sdks.md#testing) and checks what each prints. The
Go, Python, Rust and Ruby samples need their toolchains, so each SDK's CI lane
runs its own.

## Changelog

### 2026-12-22 — A documentation site built from Markdown

Outside developers had only this repository's Markdown, which is written for
people who change Rally. The site is static files inside the platform's
assets because that needs no new domain, Worker or deploy. Rejected: a docs
framework, whose own theme, router and client bundle would have to be bent to
the console's look and to samples in six languages; and publishing `docs/` as
it is, because its reader is different. That choice means a fact can live in
two places, so each page names the files it mirrors and `AGENTS.md` requires a
Markdown change to be carried over. A future change has to keep `mirrors`
true, and keep samples as programs that run rather than text in a page.
