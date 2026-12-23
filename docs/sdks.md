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
- **Convenience is thin.** `output_text` on a response joins its message text,
  as OpenAI's SDKs do. Field names and values are the wire's. Nothing else
  hides the wire shape.

### Where the five differ on purpose

The five cover one API, and each does it the way its language's own
libraries do. A developer should not be able to tell that four other SDKs
exist. When a feature is added to all five, decide its shape once per
language, from that language's standard library and its most used HTTP
clients, and not by porting the first one written.

| | TypeScript | Python | Go | Rust | Ruby |
| --- | --- | --- | --- | --- | --- |
| Client from the environment | `new Rally()` | `Rally()` | `rally.NewClient()` | `Client::from_env()` | `Rally::Client.new` |
| Telling failures apart | `instanceof` one of four subclasses, then `status` | an exception class for each status, for `except` | `errors.As` to `*rally.Error`; `errors.Is` for the cause | `match` on the `Error` enum | an exception class for each status, for `rescue` |
| A stream cut short | `StreamError` | `StreamError` | wraps `io.ErrUnexpectedEOF` | `Error::StreamCutOff`, `Error::StreamEnded` | `Rally::StreamError` |
| Reading a stream | `for await` | `with` and `for`, or `async with` and `async for` | `Next`, `Current`, `Err`, or `range stream.All()` | a `Stream`, with `StreamExt` | a block, or an `Enumerable` |
| Releasing a stream | leaving the loop | the `with` block | `defer stream.Close()`, or the end of the `range` | dropping it | the end of the block |
| The whole event log | `for await` over `events.list()`, which is also a promise of one page | `page.auto_paging_iter()` | `range Events.All()` (`iter.Seq2`) | `events.list_all()`, a `Stream` | `page.auto_paging_each`, an `Enumerator` without a block |
| Yes-or-no fields | the field | the field | the field | the field | a `?` method too (`error?`, `deleted?`, `next_page?`) |
| Known string values | string literal unions | `Literal` types | untyped constants (`rally.ItemFunctionCall`, `rally.SessionStatusIdle`) | enums with a catch-all | plain strings, matched with `case`/`in` |

Two differences need their reason kept. TypeScript has no class for each
status because a `catch` clause cannot pick by class, so such classes only
add `instanceof` chains over a `status` the caller can already branch on;
Python and Ruby have them because `except` and `rescue` do pick by class.
Go has neither error subtypes nor sentinel errors for a status: one struct
found with `errors.As` is what `net/http` callers expect, and the standard
sentinels (`context.DeadlineExceeded`, `io.ErrUnexpectedEOF`) are wrapped
where they say what happened.

### Publishing

| SDK | Published as | Version lives in |
| --- | --- | --- |
| TypeScript | [`@juno-ai-labs/rally`](https://www.npmjs.com/package/@juno-ai-labs/rally) on npm | `package.json` |
| Python | [`rallywithai`](https://pypi.org/project/rallywithai/) on PyPI | `pyproject.toml` and `uv.lock` (`uv version <version>` sets both) |
| Rust | [`rallywithai`](https://crates.io/crates/rallywithai) on crates.io | `Cargo.toml` and `Cargo.lock` |
| Ruby | [`rallywithai`](https://rubygems.org/gems/rallywithai) on RubyGems | `lib/rally/version.rb` |
| Go | `github.com/juno-ai-labs/avalon/sdks/go/v2`, served by the Go proxy | the tag, and its major version in `go.mod`'s module path |

**To release one SDK**, change its version, merge that to `main`, then tag the
merged commit `sdks/<language>/v<version>` and push the tag:

```bash
git tag sdks/python/v0.2.0 origin/main && git push origin sdks/python/v0.2.0
```

`.github/workflows/publish-sdks.yml` runs every CI check on that commit,
fails if the tag and the package's version differ, and publishes. The five are
versioned apart. A Go tag is live as soon as it is pushed, before the checks
finish, because Go reads the repository itself. A new Go major version also
changes the module path's `/v2` ending: in `go.mod`, in every import, and in
the workflow's `go list` line. No registry lets a version be
replaced, so a bad release is fixed by the next version.

**The workflow holds no registry token.** Each registry is set to trust this
repository, the file name `publish-sdks.yml` and the GitHub environment
`registries`. Required reviewers on that environment make a person approve
each publish. The first release of each package needs this setup, once:

- **PyPI.** Add a pending publisher at
  <https://pypi.org/manage/account/publishing/> for project `rallywithai`, then
  push the tag. A pending publisher does not reserve the name.
- **RubyGems.** Add a pending trusted publisher at
  <https://rubygems.org/profile/oidc/pending_trusted_publishers> for gem
  `rallywithai`, from the account whose id the workflow passes as `owner`, then
  push the tag.
- **npm.** A package must exist before npm can trust a workflow, so publish the
  first version by hand and push no tag for it. An owner of the `juno-ai-labs`
  npm organization runs `npm login`, then in `sdks/typescript`
  `pnpm pack --out rally.tgz` and `npm publish rally.tgz`. Then add the trusted
  publisher in the package's settings and allow `npm publish`. npm drops a
  trusted publisher that has not published within two days, so add it just
  before the second release.
- **crates.io.** The first version is by hand here too, with no tag:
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

### 2026-12-23 — Each SDK reads as its language's own library

**What changed:** Each SDK gained the forms its language's developers reach
for first, listed under
[Where the five differ on purpose](#where-the-five-differ-on-purpose), and
all five moved to 2.0.0. Python and TypeScript raise subclasses of
`RallyError` (Python one for each status, TypeScript four by where the call
failed). All five read the whole event log through the language's iterator.
Go streams and logs work with `range`, a cut stream wraps
`io.ErrUnexpectedEOF`, and item types and session statuses have constants.
Rust builds a client from the environment with `Client::from_env()`, and
`Client::new()` is gone. Ruby's streamed calls take a block and its models
answer `?` methods. The Go module path now ends in `/v2`.

**Why:** An audit of the five against their languages' own libraries found
them hand-written and mostly native, but three parts were one design copied
five times. Python, TypeScript and Go had a single error type, so a Python
caller wrote `if error.status == 404` inside `except RallyError` where every
other Python client lets `except NotFoundError` do it. All five left paging to
the caller as an `after` and `has_more` loop, the wire's shape, where each
language has a standard way to walk a long list. Streams read one way in Go
and Ruby, without the `range` and block forms those languages added or have
always had. Rust's `Client::new()` read environment variables and could fail,
which no Rust reader expects of a `new` with no arguments. The change shipped
as 2.0.0 because the team asked for a major version; its reasoning beyond the
breaks below was not recorded. Three parts can break a 1.0.0 caller: `Client::new()` removed in Rust, `error.name` in TypeScript,
and a cut stream's error text in Go. Python and Ruby break nothing and moved
with the rest so one number names this surface in every language.

**Considered and rejected:** Keeping `Client::new()` as a deprecated alias:
1.0.0 had been out one day, and a major version is the one time it can go.
Renaming what has precedent in its language (Go's `New` and `NewStreaming`,
as `openai-go` names them; `participants.put`; Rust's `retrieve`) or dropping
the paged `list`: a major version allows it, but none of them was wrong. A
class for each status in TypeScript: see the table's note. Typed errors in Go
(`rally.NotFoundError`), where one struct found with `errors.As` is the
norm. Turning wire fields into the language's own case, or Unix seconds into
date types: a developer reads the API reference and the SDK side by side, and
"Convenience is thin" is why a new server field works in an old client.
`Symbol.asyncDispose` on TypeScript streams: leaving a `for await` already
closes the connection and `AbortSignal` already cancels it. Leaving Go at
1.x while the others moved: the Go change is additive but for an error's
text, yet a Go developer reading "Rally SDK 2" docs would find no v2 module.

**Consequences:** `RallyError` in Python and TypeScript, `*rally.Error` in Go
and `Rally::Error` in Ruby stay the type every failure is, so a new failure
is a subclass or a wrapped cause, never a sibling. A new list route gets the
same pair in every SDK: a call for one page and the language's iterator over
all of them; the iterator must stay lazy, because a session's log has no
upper size. Go 1.x callers stay on `.../sdks/go` until they change their
import to `.../sdks/go/v2`; `go get -u` will not move them, and whether 1.x
gets fixes is not decided. Each README has an "Upgrading from 1.x" section to keep
true until 1.x no longer matters.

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
