# Documentation index

Every engineering, product and operations document for Rally lives in this
folder. Read the document whose scope matches what you are about to touch,
and update it in the same change. This index is the one registry: a new
document is added here in the change that creates it.

These documents are for people who work on Rally. External developers read the
documentation site, whose pages carry parts of them over: after changing a
Markdown file, run `pnpm docs:mirrors` and
[update the pages it prints](docs-site.md#replicating-a-markdown-change).

## How to use this index

- **Onboarding?** Read the [product contract](PRDs/2026-08-05_avalon-implementation-brief/prd.md),
  then the [multi-person agent API PRD](PRDs/2026-12-17_multi-person-agent-api/prd.md)
  and its [design](PRDs/2026-12-17_multi-person-agent-api/design.md), then
  [`rally-server.md`](rally-server.md).
- **Starting a session?** [`dev-environment.md`](dev-environment.md) before any
  setup, server or browser command.
- **Writing a test?** [`testing.md`](testing.md).
- **Building or changing a large module?** It gets its own document with a
  changelog, to the shape in [`module-documents.md`](module-documents.md).
- **Writing a PRD?** [`prds.md`](prds.md). PRDs live in dated folders under
  `PRDs/` and are not listed here.

## Architecture

| Document | Owns |
| --- | --- |
| [`rally-server.md`](rally-server.md) | `@rally/server`: the routes, the ports, a session request and its turn, tool authorization, MCP credentials, metering, the trust model. |
| [`session-store.md`](session-store.md) | The `SessionStore` interface, its eighteen guarantees and suite, the Postgres adapter and schema. |
| [`code-mode.md`](code-mode.md) | `code_execute` on Worker Loader: call matching, function hand-off and replay. |
| [`hosted-platform.md`](hosted-platform.md) | `apps/platform` and `apps/console`: accounts, keys, the credit ledger, Stripe. |
| [`docs-site.md`](docs-site.md) | `apps/docs`, the public documentation at `rallywith.ai/docs`: its pages, samples, API reference and checks, and carrying a Markdown change over to it. |

## Building on Rally

| Document | Owns |
| --- | --- |
| [`sdks.md`](sdks.md) | The five SDKs under `sdks/`: their shared surface, conventions, test server and publishing. |
| [`building-a-multi-person-chat.md`](building-a-multi-person-chat.md) | Walkthrough of the terminal and browser chat examples under `examples/`. |
| [`moving-from-the-openai-sdk.md`](moving-from-the-openai-sdk.md) | Moving a one-person OpenAI SDK app to Rally and making it multi-person. |

## Decisions and analysis

| Document | Owns |
| --- | --- |
| [`jev-best-practices.md`](jev-best-practices.md) | Using the JEV decision models, which the addressing classifier calls. |

## How we work

| Document | Owns |
| --- | --- |
| [`dev-environment.md`](dev-environment.md) | Installing, the local Postgres, running the server and platform, quality gate caches. |
| [`testing.md`](testing.md) | Which suite a test belongs in, how much to run, proving a test can fail. |
| [`coding-practices-and-style.md`](coding-practices-and-style.md) | Repository-wide implementation rules. |
| [`type-safety-boundaries.md`](type-safety-boundaries.md) | Where a deliberate type escape may live. |
| [`naming-a-schema-failure.md`](naming-a-schema-failure.md) | Naming the field a rejection rejected, without leaking data. |
| [`adding-security-defensive-and-other-limits.md`](adding-security-defensive-and-other-limits.md) | Why a limit's number is the team's to set. |
| [`writing-prompts.md`](writing-prompts.md) | The prompt text Rally itself sends to a model. |
| [`module-documents.md`](module-documents.md) | When a module gets a document, its sections, its changelog. |
| [`prds.md`](prds.md) | Where a PRD lives and how it is written. |
| [`pull-requests.md`](pull-requests.md) | The shape of a pull request description, the CLA, the public repository rule. |
