<!--
The full specification is docs/pull-requests.md. Read it before filling this in.

This repository is public. Do not put personal information, device
identifiers, real resource IDs, or secrets anywhere in this pull request, its
commits, or its screenshots: see
docs/pull-requests.md#this-repository-is-public.

Open this pull request ready for review. This repository does not use draft
pull requests; if the change is not ready for a reviewer, leave it on the branch.

The five sections below are required and always keep their headings. If one has
nothing to say, write `N/A: <reason>` rather than deleting it.

Optional sections are collected at the bottom. Uncomment the ones that apply and
delete the rest. Do not leave empty headings behind.

Who must check the CLA box below, and who deletes it: see
docs/pull-requests.md#contributor-license-agreement.
-->

- [ ] I agree to the [Contributor License Agreement](https://github.com/juno-ai-labs/avalon/blob/main/CLA.md) for this and all my contributions.

## Summary

<!--
One or two paragraphs. Lead with the outcome a user or developer sees, not a
file list, and keep rationale to one framing clause. This appears in
notifications and the merge commit, so keep it self-contained: a reviewer
should be able to read only this and know whether the change concerns them.
-->

## Motivation

<!--
Why this is worth making now, so a reviewer who was not in the room
understands the problem before reading the solution.

- Bug fix: the symptom, how it triggers, who is affected and how badly, and the
  root cause where known.
- Feature: the job to be done, the gap today, the cost of not doing it. Link
  the issue, PRD section, or request behind it.
- Refactor, chore, or tooling: the friction removed and what it unblocks.
-->

## Key changes

<!--
The substantive changes, grouped by area with bold lead-ins. Every change a
reviewer needs to see appears here.

**Server:**
- …

**Platform:**
- …

**Contracts:**
- …
-->

## Implementation details

<!--
How it works underneath: the data flow, the validation path, the store or
upstream boundary it crosses, and why this approach over the obvious one.
-->

## Notable internals

<!--
The subtle parts a future maintainer needs. If a reviewer would ask "why does
that work?", answer it here.
-->

<!-- OPTIONAL SECTIONS: uncomment what applies, delete the rest.

## Key design decisions

1. <decision>: <reason>

## Architecture highlights

- <new tables, store methods, endpoints, adapters>

## Database migrations

Required whenever this change adds a migration under packages/server/migrations/
or apps/platform/migrations/. Confirm the numeric prefix is unique and greater
than every migration on the base branch.

- `NNNN_name.sql`: <what it does; safe on a database that already has rows?>

## Self-host impact

Required whenever someone running apps/self-host or their own createRallyServer
must change something on upgrade.

- <the new variable, secret, binding, migration, or option, and what breaks
  without it>

## Security and trust model

Required in spirit whenever the change touches API key handling, MCP credential
storage, who may use a tool, Stripe webhook verification, untrusted model,
upstream or MCP payloads, or where secrets live.

Also required when the change added a defensive limit and left it open: one row
per limit, so the team can set the numbers. `rg "LIMIT UNSET"` finds them all.
See docs/adding-security-defensive-and-other-limits.md.

- <the trust surface this opens or closes>
- <`CONSTANT` in `path`: bounds <what>; open at <value>; trips <how>; derive
  from <the arithmetic, with every assumption shown>; safe to ship open because
  <reason>>

## Provider configuration

- <the OpenRouter, Stripe, Cloudflare, or Postgres provider setting that must be
  applied outside the repository, and what breaks without it>

## Related or new documentation

A change that creates or substantially changes a large module also carries that
module's document in docs/ and a new entry in its Changelog saying why. See
docs/module-documents.md.

- <the docs/ files added or updated, naming any module document whose Changelog
  gained an entry>

## Reviewer notes

- <migration number collisions, deferred work, known-failing checks>
- <each limit left open above, named again here as deferred work>

## Validation

- `pnpm lint`, `pnpm typecheck`, and the tests covering what you touched
  (docs/testing.md#how-much-to-run): <outcome, or "none, documentation only">
- <`pnpm test:scripts` and `pnpm build`, where those moved>
- <for visible console changes: the screens captured from a real browser>
- <pre-existing failures, called out as pre-existing>

-->
