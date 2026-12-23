# SDKs

Rally ships client libraries in five languages: TypeScript, Python, Go, Rust
and Ruby. Each is written by hand to read like the best library in its
language, and each covers the whole API: the stateless
[`POST /v1/responses`](rally-server.md#two-shapes) shape with its compact
endpoint, and the stateful session shape. The HTTP API in
[`packages/contracts/openapi.json`](../packages/contracts/openapi.json) is the
source of truth; an SDK adds no behavior the server does not have.

## Where the code lives

| Path | What it is |
| --- | --- |
| `sdks/typescript` | `@juno-ai-labs/rally`, a pnpm workspace package. Zero runtime dependencies; uses the platform `fetch`. |
| `sdks/python` | The `rallywithai` distribution, imported as `rally`. Built with `uv`. |
| `sdks/go` | Module `github.com/juno-ai-labs/avalon/sdks/go/v2`, package `rally`. Standard library only. |
| `sdks/rust` | Crate `rallywithai`, library `rally`. |
| `sdks/ruby` | Gem `rallywithai`, required as `rally`, module `Rally`. Standard library only. |
| `packages/server/scripts/sdk-test-server.ts` | The server every SDK's end-to-end tests run against. |

Each SDK's checks, as CI runs them (the end-to-end tests start the test
server through pnpm, so they need the workspace installed and a Postgres):

| SDK | Checks |
| --- | --- |
| TypeScript | `pnpm --filter @juno-ai-labs/rally typecheck`, `pnpm --filter @juno-ai-labs/rally test` (and the root `pnpm lint`) |
| Python | `uv sync --locked`, `uv run ruff check`, `uv run ruff format --check`, `uv run mypy`, `uv run pytest` |
| Go | `gofmt -l .`, `go vet ./...`, `go test -race ./...` |
| Rust | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` |
| Ruby | `bundle exec rubocop`, `bundle exec rake test` |

The SDKs are MIT licensed; the rest of the repository is not
([`LICENSING.md`](../LICENSING.md)).

## How it works

### The surface every SDK covers

| Operation | Route |
| --- | --- |
| Create a response, whole or streamed | `POST /v1/responses` (`stream: true` for server-sent events) |
| Compact a transcript | `POST /v1/responses/compact` |
| Create, get, update, delete a session | `POST /v1/sessions`, `GET`, `POST`, `DELETE /v1/sessions/{session_id}` |
| Add or replace, remove a participant | `PUT`, `DELETE /v1/sessions/{session_id}/participants/{participant_id}` |
| Post events, whole or streamed | `POST /v1/sessions/{session_id}/events` (`Accept: text/event-stream` to stream the turn) |
| List events after a sequence (500 a page unless `limit` says otherwise) | `GET /v1/sessions/{session_id}/events?after=&limit=` |

Rally's additions to Open Responses (`participants`, `author`, `addressing`,
`on_behalf_of`, the `rally:no_reply` and `rally:refused_call` items,
`usage.cost` and `cost_details`) are typed, never left as untyped extras. A
stream adds no event of its own: `addressing` is on the response that
`response.created`, `response.in_progress` and the final event carry, so a
caller reads it before any output. A function call streams as OpenAI's does:
`response.output_item.added` with empty `arguments`, the arguments in
`response.function_call_arguments.delta` and `.done`, and the whole item in
`response.output_item.done`. Fields Rally passes through to the model
(`temperature`, `reasoning` and the rest) stay accepted: a request type allows
extra fields, and a response keeps fields it does not know about rather than
failing on them, because Rally and OpenRouter add fields over time.

### Conventions all five share

- **Configuration.** An API key and a base URL, from options or from
  `RALLY_API_KEY` and `RALLY_BASE_URL`. There is no default base URL: Rally is
  self-hosted first, so a client with no base URL fails at construction with
  a message naming both ways to set it.
- **Errors.** A non-2xx response raises or returns an error carrying
  `status`, `type`, `code`, `param` and `message` from Rally's error body, so a
  caller can branch on `code` and read which field `param` names. Every
  failure is one base type, so one handler catches them all; how a caller
  tells them apart is [the language's](#where-the-five-differ-on-purpose).
- **Streaming.** One server-sent events parser per SDK, used by both
  streamed routes, yielding typed events through the language's own iterator
  (an async iterator, a generator, an `Iterator`, a `Stream`, an `Enumerator`).
  A streamed `error` or `response.failed` event raises the base error type
  (its stream subclass where the language has classes). A
  2xx answer to a streamed call that is not `text/event-stream` raises (a
  proxy that drops `Accept` would otherwise look like an empty turn), and so
  does a body that ends inside an event.
- **Limits are open.** Retries, the wait between them and timeouts are
  options with no default value: a client makes one attempt and waits as long
  as the platform does, unless the caller sets a number. Per
  [the limits rule](adding-security-defensive-and-other-limits.md) the
  defaults are the team's to set.
  - A retry follows a failed connection, a timeout, or a 408, 429 or 5xx. It
    waits as long as `Retry-After` says (seconds or an HTTP date, with no
    ceiling); without one, it goes at once unless the caller set a retry
    delay (`initial`, `max`: a random wait up to a ceiling that starts at
    `initial` and doubles each retry, never past `max`).
  - A timeout bounds each attempt: a JSON answer until its whole body is
    read, a stream only until its headers arrive, so a quiet stretch in a
    long turn does not cut the stream.
  - Creating a session is never retried, whatever the setting: the server
    cannot tell a repeat from a new request, so a retry after a lost answer
    would leave a second session.
  - A session event post carries client event ids when retries are on. The
    server stores each id once (store guarantee 3), so the retry is safe, but
    its answer holds only events it had not stored: a client that lost the
    first answer reads the turn with `GET .../events`.
- **Per-call options.** Timeout, retries, retry delay and headers can be set
  for one call: `RequestOptions` (TypeScript), an `Option` on each method
  (Go), `with_options` (Python and Rust), `request_options:` (Ruby).
- **TLS is the runtime's.** No SDK pins a TLS version, cipher or key-exchange
  group, or turns off certificate checks. Post-quantum key exchange
  therefore follows the runtime (Node 22.20+, OpenSSL 3.5, rustls with
  aws-lc-rs, Go 1.24+), as [`rally-server.md`](rally-server.md#security-and-trust-model)
  describes for the server.
- **A write's answer carries the events it stored.** A session update, a
  participant `PUT` and a participant `DELETE` return the object with an
  `events` list (`SessionUpdated`, `UpdatedSession` in Rust; the participant
  types). A raised budget or a removal can run a queued turn in that request,
  and its events, and any error that stopped it, are only in that answer.
- **Lists.** `events.list` returns one page as the server sent it. Each SDK
  also reads the log to its end through the language's own iterator, asking
  for the next page (`after` set to the last page's `last_sequence`) only when
  the caller's loop reaches it, so a loop left early makes no more requests.
  An empty page ends it even when `has_more` is true, as `limit=0` gives:
  there is no later sequence to ask from.
- **Convenience is thin.** `output_text` on a response joins its message text,
  as OpenAI's SDKs do. Field names and values are the wire's. Nothing else
  hides the wire shape.

### Where the five differ on purpose

The five cover one API, and each does it the way its language's own
libraries do. When a feature is added to all five, decide its shape once per
language, from that language's standard library and its most used HTTP
clients, and not by porting the first one written. Each README shows its
SDK's forms; this table keeps only the choices that differ for a reason.

| | TypeScript | Python | Go | Rust | Ruby |
| --- | --- | --- | --- | --- | --- |
| Telling failures apart | `instanceof` one of four subclasses, then `status` | an exception class for each status | `errors.As` to `*rally.Error`; `errors.Is` for the cause | `match` on the `Error` enum | an exception class for each status |
| Reading a stream | `for await` | `with` and `for` | `range stream.All()`, or `Next`, `Current`, `Err` | a `Stream` | a block, or an `Enumerable` |
| The whole event log | `for await` over `events.list()` | `page.auto_paging_iter()` | `range Events.All()` | `events.list_all()` | `page.auto_paging_each` |

TypeScript has no class for each status because a `catch` clause cannot pick
by class; Python's `except` and Ruby's `rescue` can. Go has no error subtypes:
one struct found with `errors.As` is what Go callers expect, and the standard
sentinels (`context.DeadlineExceeded`, `io.ErrUnexpectedEOF`) are wrapped
where they say what happened.

### Publishing

| SDK | Published as | Version lives in |
| --- | --- | --- |
| TypeScript | [`@juno-ai-labs/rally`](https://www.npmjs.com/package/@juno-ai-labs/rally) on npm | `package.json` |
| Python | [`rallywithai`](https://pypi.org/project/rallywithai/) on PyPI | `pyproject.toml` and `uv.lock` (`uv version <version>` sets both) |
| Rust | [`rallywithai`](https://crates.io/crates/rallywithai) on crates.io | `Cargo.toml` and `Cargo.lock`; a major version also changes the install line in `README.md` |
| Ruby | [`rallywithai`](https://rubygems.org/gems/rallywithai) on RubyGems | `lib/rally/version.rb` |
| Go | `github.com/juno-ai-labs/avalon/sdks/go/v2`, served by the Go proxy | `version.go`; a major version also changes the module path's `/v2` ending, in `go.mod` and in every import |

**To release one SDK, change its version and merge that to `main`.** Nothing
else: no tag is pushed by hand.

`.github/workflows/publish-sdks.yml` runs when a change under `sdks/` reaches
`main`. It reads each SDK's version and releases the ones that have no tag
`sdks/<language>/v<version>` yet, so a merge that leaves a version alone
publishes nothing. For each release it runs every CI check on that commit,
publishes, and then pushes the tag. The tag is the record that a version is
out. The five are versioned apart.

- **A failed publish leaves no tag**, so rerunning the failed job, or running
  the workflow by hand from the Actions tab, tries again. A run started from
  any branch but `main` releases nothing.
- **Go's tag is its release.** It is live as soon as the job pushes it,
  because Go reads the repository itself. The job first checks that the
  module path ends in the version's major.
- **No registry lets a version be replaced**, so a bad release is fixed by the
  next version.
- **If a registry took a package and the tag push then failed**, the next run
  tries that version again and the registry refuses it. Push that one tag by
  hand.

**The workflow holds no registry token.** Each registry is set to trust this
repository, the file name `publish-sdks.yml` and the GitHub environment
`registries`. Required reviewers on that environment make a person approve
each publish, Go's included; with none set, a merge publishes on its own. The
first release of each package needs this setup, once:

- **PyPI.** Add a pending publisher at
  <https://pypi.org/manage/account/publishing/> for project `rallywithai`, then
  merge the version. A pending publisher does not reserve the name.
- **RubyGems.** Add a pending trusted publisher at
  <https://rubygems.org/profile/oidc/pending_trusted_publishers> for gem
  `rallywithai`, from the account whose id the workflow passes as `owner`, then
  merge the version.
- **npm.** A package must exist before npm can trust a workflow, so publish the
  first version by hand and push its tag by hand, so the workflow does not try
  it. An owner of the `juno-ai-labs`
  npm organization runs `npm login`, then in `sdks/typescript`
  `pnpm pack --out rally.tgz` and `npm publish rally.tgz`. Then add the trusted
  publisher in the package's settings and allow `npm publish`. npm drops a
  trusted publisher that has not published within two days, so add it just
  before the second release.
- **crates.io.** The first version is by hand here too, tag included:
  `cargo login`, then `cargo publish` in `sdks/rust`. Then add the trusted
  publisher in the crate's settings.
- **Go.** Nothing to set up.

## Invariants

- **An SDK sends what the caller wrote.** No defaults are filled into a
  request; the server owns defaults. If an SDK filled them, a changed server
  default would not reach SDK users.
- **An unknown field or event type is kept, not rejected.** Otherwise a server
  release breaks every deployed client.
- **No secret is logged or put in an error message.** The API key and MCP
  tokens in a request never appear in an error, a debug string or a test
  snapshot.

## Boundary

The SDKs depend only on the HTTP API. They do not import `@rally/contracts`
(the TypeScript SDK included), so each can be published and versioned alone.

## Failure modes and limits

A transport failure surfaces as the language's own connection error, wrapped
in the SDK's error type with no `status`. A response stream that ends without
its terminal event raises rather than returning a partial result.

A session stream has no terminal event: it closes when the request's work is
done, after `session.idle`, `session.requires_action`, a queued turn or a
`rally:no_reply`. Read it to the end, past a `session.turn.cancelled` too: it
can carry the next person's turn, and closing it stops that turn. A stream cut between two events therefore looks complete to
every SDK; one cut inside an event raises. Closing that gap needs a final
event from the server, which is not decided. Streamed failures carry only
`code` and `message`, not `type` or `param`.

## Testing

Each SDK has two suites:

- **Unit tests** for what can be decided without a server: the SSE parser on
  split and multi-line frames, a streamed function call in the order Rally
  sends it, error decoding, configuration, URL building.
  Each asserts the subject's output, never a mock's own value.
- **End-to-end tests** that start `pnpm --filter @rally/server
  sdk-test-server`, read its one JSON line (`url`, `apiKey`, `mcpUrl`), and
  run the client against the real server over Postgres. The server's model is
  scripted by the message text (see the script's header): `call <tool> {json}`
  makes it call a tool, a tool result makes it say `Result: <output>`, `slow`
  delays it, and `(people)` makes the addressing model answer "people".

Every SDK's end-to-end suite proves the same behaviors:

1. A stateless reply, read through `output_text`.
2. A streamed stateless reply whose text deltas join to the final text.
   Streamed among people, the created and the final response carry
   `addressing`, and a function call's arguments arrive once.
3. A function call handed back, answered with `function_call_output`, and the
   model's `Result:` reply.
4. A message among people returns `rally:no_reply`.
5. A personal tool asked for by someone else returns `rally:refused_call`
   naming its owner.
6. Compaction returns one `compaction` item.
7. A session's lifecycle: create, get, update, add and remove a participant,
   delete.
8. A session turn where a participant's MCP tool runs with their token
   (`mcp_call` with `on_behalf_of`), then `Result: 5`.
9. A session turn that hands back a function call (`requires_action`), the
   tool result posted, and the turn completing.
10. Streamed session events, listing events after a sequence, and reading
    the rest of the log two events a page through the SDK's iterator.
11. A wrong key raises the error type with status 401; an invalid field
    raises it with `param` naming the field. Where the language has a class
    for each, the test names the class.

The documentation site shows one sample per task in every language, from
`apps/docs/samples`. They are whole programs, and each SDK's CI lane runs its
own with `node apps/docs/scripts/run-samples.mjs <language>`, so a changed SDK
surface fails there until the sample is updated ([docs-site.md](docs-site.md)).

The test server stops when its stdin closes if stdin is a pipe or a socket
(what Node's `spawn` gives a child), so a suite that ends or dies takes its
server and database with it. A terminal or `/dev/null` is neither, so a
server started by hand runs until it is signalled.

The TypeScript SDK's package exports its built `dist`, so the root `pnpm
typecheck` and `pnpm test` build it first; the two chat examples under
`examples/` import it like any app would and run against the same test server.

## Changelog

### 2026-12-23 — Merging a version releases it

**What changed:** `publish-sdks.yml` runs when a change under `sdks/` reaches
`main`, releases each SDK whose version has no tag, and pushes the tag itself
after the registry takes the package. It no longer runs on a pushed tag. Go
gained `version.go`, and sends its version in `User-Agent` as the others do.

**Why:** A release was two steps, and the second, a tag pushed by hand, was
forgotten or out of reach: 2.0.0 was merged while the docs site already
installed it, and the tags could not be pushed from where the merge was made.
The version file was already the statement of what should be out, so the
workflow now acts on it.

**Considered and rejected:** A second workflow that pushes the tag and lets
the old one publish: a tag pushed with the workflow's own token starts no
workflow, so it would need a stored token that can write to the repository.
Releasing on every change under `sdks/` by raising the version for the
author: which number comes next is a judgment about what broke. Asking each
registry what is published: five clients where a tag list is one call.

**Consequences:** The version in a pull request is now a release decision,
so review it as one. The tag is pushed after the publish, never before, or a
failed publish would look done. The workflow's file name and the `registries`
environment are still what the registries trust.

Shipped in [#1781](https://github.com/juno-ai-labs/avalon/pull/1781).

### 2026-12-23 — Each SDK reads as its language's own library

**What changed:** Each SDK gained the forms under
[Where the five differ on purpose](#where-the-five-differ-on-purpose), and
all five moved to 2.0.0. The Go module path now ends in `/v2`.

**Why:** An audit against each language's own libraries found three parts
that were one design copied five times: a single error type in Python,
TypeScript and Go, paging left to the caller as the wire's `after` and
`has_more` loop, and Go and Ruby streams without `range` and blocks. Rust's
`Client::new()` also read the environment and could fail, which no Rust
reader expects of a `new` with no arguments. The team asked for a major
version in all five. 1.0.0 had no users, so nothing was kept for it:
`Client::new()` is gone, TypeScript's `error.name` is the subclass's name, a
cut Go stream's error text changed, and a page of events can no longer be
pickled in Python or marshalled in Ruby.

**Considered and rejected:** Renaming what has precedent in its language
(Go's `New` and `NewStreaming`, `participants.put`, Rust's `retrieve`): none
was wrong. Turning wire fields into the language's own case, or Unix seconds
into date types: "Convenience is thin" is why a new server field works in an
old client. `?` methods for Ruby's yes-or-no fields, for the same reason.
Raising a stream error when a connection drops mid-stream: all five report it
as a connection error, with the runtime's error as the cause.

**Consequences:** The base error type in each SDK stays the type every
failure is, so a new failure is a subclass or a wrapped cause, never a
sibling. A new list route gets a call for one page and the language's
iterator over all of them, and the iterator must stay lazy, because a
session's log has no upper size.

Shipped in [#1779](https://github.com/juno-ai-labs/avalon/pull/1779).

### 2026-12-22 — Published packages, under MIT

**What changed:** Each SDK is published to its language's own registry by
pushing a tag, `sdks/<language>/v<version>`. The packages are
`@juno-ai-labs/rally` on npm and `rallywithai` on PyPI, crates.io and RubyGems;
the import in the last three is still `rally`. The SDKs moved from the AGPL and
commercial licenses to MIT.

**Why:** The SDKs could only be installed from a checkout or a git URL. An SDK
also ships inside its user's app, and most companies will not ship AGPL code.
The jobs use each registry's trusted publishing, because a stored token that
can publish to every user is the secret most worth not having.

**Considered and rejected:** `@rally/sdk` on npm, because the `@rally` scope was
already registered. `rally-sdk` elsewhere, because PyPI refuses it as a
lookalike of an unrelated project, `raily-sdk`, and one name on all three is
easier to find. For Go, a separate repository or a path on our own domain:
either gives a better name and one more thing to keep running. A rule limiting
who may push release tags: anyone who can push to the repository may release.

**Consequences:** The workflow's file name and the `registries` environment are
part of the registries' settings, so renaming either breaks publishing. The tag
form is fixed, because Go requires it for a module in a subfolder. The server
keeps its licenses, so its code must not be copied into an SDK unless Juno
means to release it under MIT. A published version keeps its license and cannot
be replaced.

Shipped in [#1774](https://github.com/juno-ai-labs/avalon/pull/1774).

### 2026-12-17 — Five hand-written SDKs over one test server

Rally is an API, so its first users meet it through a client library. The
SDKs are written by hand rather than generated from the OpenAPI document,
because the generators available produce code that reads like the generator
in every language, and the streaming and multi-person types are where a
developer spends their time. Rejected: wrapping each language's OpenAI SDK,
which covers the stateless shape only and would type Rally's fields as
untyped extras. Every SDK's end-to-end suite runs against the real server
through one script, so a behavior proven in one language is proven the same
way in all five; a change to the API has to keep that script's scripted model
able to drive it.

A cross-language review settled where the five first disagreed. Session
creation is never retried, because the create route takes no client id and a
retry after a lost answer makes a second session; this is the one place the
SDKs refuse a setting the caller gave. A body that ends inside an event
raises in all five rather than dropping the event, because a session stream
has no terminal event and a silent drop would hand back a partial turn. A
timeout bounds each attempt rather than each socket read, so a slow tool call
in a streamed turn is not cut off. Rejected: a default backoff or retry count,
which are numbers for the team. The SDKs type no Rally-only stream event:
`addressing` is read from the response in `response.created`, because OpenAI's
SDK raises on a stream event type it does not know, and a stateless stream has
to stay readable by it. A session update returns the session with its
`events`, as the participant writes do, because a raised budget can run a
queued turn in that request and a type without the field dropped its events.
