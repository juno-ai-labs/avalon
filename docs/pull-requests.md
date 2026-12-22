# Creating a GitHub pull request

This document defines the **required shape of every pull request description**
in this repository, and the rules for opening and landing the pull request.
Read it before opening one. The diff shows _how_ something changed; the
description is the lasting record of _what_ changed and _why_, and the
reviewer's map through the change.

[`.github/pull_request_template.md`](../.github/pull_request_template.md)
pre-fills a new pull request with this shape. The template is the layout; this
document is the specification behind it, and the two change together.

## This repository is public

`juno-ai-labs/avalon` is a public repository. Anyone can read every pull request
title, description, comment, review, commit message, branch name, and attached
screenshot or log, and GitHub keeps edit history, so deleting something later
does not take it back. Write every one of them for that reader.

Never put any of the following into a pull request or its commits:

- **Personal information**: anything that identifies a user or customer, an
  employee's contact details, and any content from anyone's sessions,
  transcripts, or messages. Authors, reviewers, and `Co-Authored-By` lines name
  employees by design and are fine.
- **Device identifiers**: hardware or install IDs, serial numbers, machine or
  internal hostnames, IP addresses, or MAC addresses. Public service hostnames
  are fine.
- **Resource IDs**: any real ID from production or staging (accounts, keys,
  sessions, Cloudflare resources, Stripe or OpenRouter objects), and request or
  trace IDs. Config that must carry such an ID for a deploy may hold it in a
  commit; keep it out of the pull request text.
- **Secrets.** Never commit one, in any form.

This is stricter than logging, because logs are private and a pull request is
not. When a description needs to point at a record, write a placeholder
(`<account-id>`, `<session-id>`) or use local test data, and describe the case
in words ("a session with two participants and one waiting function call").
Crop or blur screenshots taken against real accounts, and cut identifiers out of
pasted logs before they go in **Validation** or **Reviewer notes**.

If one slips in, edit it out and tell the team in private. A secret is
compromised the moment it is pushed: rotate it. An edited comment keeps the old
text in its history until someone with write access deletes that revision, and
a pushed commit stays reachable through the pull request even after the branch
is rewritten; only GitHub Support can purge it.

## Required sections

Every description **must** include these sections, in this order, as Markdown
`##` headings:

1. **Summary**: one or two paragraphs. Lead with the outcome a user or developer
   sees, not a file list, and keep rationale to one framing clause. A reviewer
   should be able to read only this and know whether the change concerns them.
   It also appears in notifications and the merge commit, so keep it
   self-contained.
2. **Motivation**: the case for the change, so a reviewer who was not in the
   room understands the problem before reading the solution.
   - **A bug fix**: the symptom, how it triggers, who is affected and how badly,
     and the root cause where known.
   - **A feature**: the job to be done, the gap today, and the cost of not doing
     it. Link the issue, PRD section, or request behind it.
   - **A refactor, chore, or tooling change**: the friction removed and what it
     unblocks. "It was bothering me" is not motivation; "this failure cost three
     sessions this week" is.
3. **Key changes**: the substantive changes, grouped by area with bold lead-ins
   (`**Server:**`, `**Platform:**`, `**Contracts:**`, `**Self-host:**`,
   `**Console:**`, `**SDKs:**`, `**Examples:**`). Every change a reviewer needs to see appears here.
4. **Implementation details**: how it works underneath: the data flow, the
   validation path, the store or upstream boundary it crosses, and why this
   approach rather than the obvious one.
5. **Notable internals**: the subtle parts a future maintainer needs. If a
   reviewer would ask "why does _that_ work?", answer it here.

## Optional sections

Include these when they apply, and omit them entirely (no empty headings) when
they do not.

- **Key design decisions**: decisions that were debated or that a reader might
  second-guess, numbered, each with its reason.
- **Architecture highlights**: the structural shape of a larger change: new
  tables, store methods, endpoints, or adapters.
- **Database migrations**: every migration the change adds under
  `packages/server/migrations/` or `apps/platform/migrations/`, by its real
  `NNNN_name.sql` filename, with one line on what it does. **Required whenever
  the change adds one.** Self-hosters run these migrations against their own
  data, so say whether it is safe on a database that already has rows. Confirm
  the numeric prefix is unique and greater than every migration on the base
  branch: two branches that each claim the next number merge cleanly in Git,
  and the migrations then run in an order nobody chose.
- **Self-host impact**: what someone running `apps/self-host` or their own
  `createRallyServer` must change on upgrade: a new variable or secret, a new
  binding, a migration, a changed option. Required whenever there is any.
- **Security and trust model**: the trust surface the change opens or closes:
  API key handling, MCP credential storage, who may use a tool, Stripe webhook
  verification, untrusted model, upstream or MCP payloads, and where secrets
  live. **Required in spirit** whenever the change touches any of those. A change
  that adds a defensive limit lists every one it leaves open here, and again
  under **Reviewer notes** as deferred work, per
  [`adding-security-defensive-and-other-limits.md`](adding-security-defensive-and-other-limits.md).
- **Provider configuration**: any OpenRouter, Stripe, Cloudflare, or Postgres
  provider setting that must change outside the repository, and what breaks if
  it is not applied before merge.
- **Related or new documentation**: the `docs/` files added or updated. When a
  change alters a subsystem, the matching document update ships in the same pull
  request. A change that creates or substantially changes a large module also
  carries that module's document and one new **Changelog** entry saying why,
  one per pull request per document and revised through review rather than
  appended to, per [`module-documents.md`](module-documents.md#granularity). A
  reviewer who sees neither should ask for them.
- **Reviewer notes**: what the reviewer needs that is not part of the change: a
  migration number collision, deferred work, a known-failing check.
- **Validation**: how it was verified. Name the commands you ran and their
  outcome: `pnpm lint` and `pnpm typecheck`, the tests that cover what you
  touched per [how much to run](testing.md#how-much-to-run), and
  `pnpm test:scripts` and `pnpm build` where those moved. For a visible change
  to the console, the screens captured from a real browser. `pnpm test` in full
  is CI's gate. Never write an outcome for a run you did not produce. "None,
  documentation only" is a complete answer where it is true. Call out
  pre-existing failures as pre-existing.

## Contributor License Agreement

Rally is dual licensed under the AGPL and a commercial license, and its SDKs
are MIT (see [`LICENSING.md`](../LICENSING.md)), so Juno AI Labs Inc must hold the right to
relicense every contribution. A pull request from anyone outside the company
keeps the CLA checkbox the template puts above **Summary**, checked, and a
reviewer does not merge it until it is. Employees and contractors whose work is
already assigned to the company delete the line. The agreement is
[`CLA.md`](../CLA.md).

## Never open a draft pull request

Every pull request is opened **ready for review**, never as a draft. Do not pass
`--draft` to `gh pr create`, do not set `draft: true` through the API, and do
not use GitHub's "Create draft pull request" button. If a change is not ready
for a reviewer, leave it on the branch.

Use the description to say what is still in flight: **Reviewer notes** for
deferred work, **Validation** for a known-failing check. If you inherit a draft,
mark it ready (`gh pr ready <n>`).

## Branch style and merge style

These are two rules that point in opposite directions, and both are deliberate.

**Only rebase a branch if there is a conflict; otherwise merge the pull
request.** Do not rebase just because `main` has moved.

### While the pull request is open: rebase

When a branch needs `main`'s content, **rebase onto it**; never merge `main`
into the branch:

```bash
git fetch origin main
git rebase origin/main
git push --force-with-lease
```

A branch then holds only its own commits, in order, on top of `main`. The diff
a reviewer reads is exactly the change under review, and the branch's history
stays bisectable.

Rebase when the branch needs `main` (a conflict, a dependency on something that
just landed), not on a schedule and **not as a pre-merge ritual**; see
[A moving `main` is not a reason to hold a clean
merge](#a-moving-main-is-not-a-reason-to-hold-a-clean-merge).

**A rebase silently drops merge commits and everything unique to them.** If a
branch already holds a `Merge main into …` commit, replaying it discards its
conflict resolutions without a warning. Before force-pushing, compare with the
pre-rebase state (`git diff <backup-ref> HEAD`) and re-commit anything dropped.

### When the pull request lands: merge

Pull requests land as **merge commits**, never squash or rebase-merge:

```bash
gh pr merge <n> --merge
```

Each merge commit on `main` is one reviewed change that can be reverted as a
unit, with its commits intact underneath. Configure the repository to allow
merge commits and to disable squash and rebase merging.

### A moving `main` is not a reason to hold a clean merge

A branch is ready to merge when its own head is green and the repository's
merge requirements are met: no conflict, plus the reviews and required checks
branch protection asks for. `main` having moved since the checks started is
**not** a third condition. Do not rebase and wait for a new run only so CI sees
the newest `main`: by the time it finishes, `main` has usually moved again.

```bash
gh pr view <n> --json mergeable,mergeStateStatus,statusCheckRollup
```

`mergeable` answers one question: can Git produce the merge without a
conflict. `CONFLICTING` is the case the rebase exists for. `UNKNOWN` means
GitHub has not finished computing the merge, which is normal for the first
seconds after a push: poll again, and do not rebase.

`MERGEABLE` is not permission to merge. `mergeStateStatus` is: `BLOCKED` means a
required review or check is outstanding, `UNSTABLE` means checks are running or
a non-required one is red, and `CLEAN` means nothing is left. Read both.

Leave branch protection's _Require branches to be up to date before merging_
off; it encodes the chase this section forbids, and it is what produces the
`BEHIND` state.

Rebase a _mergeable_ branch before merging only when something concrete in
`main`'s new commits interacts with this change: a migration number that now
collides, a rename or signature change in the same files, a contract both sides
edited.

The remaining risk is a semantic conflict: two changes Git merges cleanly that
break each other. `.github/workflows/ci.yml` runs on pull requests, and on
`main` only when `deploy-platform.yml` calls it for a merge that touches what
the platform is built from. Any other merge is first tested by the next pull
request. That is the cost accepted. A merge
queue with a `merge_group` trigger would test the combined state itself; nobody
has set one up, and whether its wait is worth it is the team's call.

When it goes wrong, `git revert -m 1 <merge-sha>` on `main` takes the whole
change out as a unit. The reverted merge stays in `main`'s ancestry, so merging
the same branch again brings back nothing: revert the revert, or land the work
as new commits.

## Conventions

- Markdown `##` for each top-level section; `**bold:**` lead-ins to group
  bullets within **Key changes**.
- Past tense ("Added the turn lease…", "Replaced the polling loop…").
- Real names for files, tables, endpoints, and migrations, so a reviewer can jump
  to them.
- A **required** section with nothing to say keeps its heading and gets
  `N/A: <reason>`. Only _optional_ sections disappear.

## Skeleton

```markdown
## Summary

<one or two paragraphs: the outcome, with a one-line framing>

## Motivation

<why this is worth making now, with links to the issue or evidence>

## Key changes

**<Area>:**

- <change>

## Implementation details

- <how it works underneath>

## Notable internals

- <the subtle parts>

## Key design decisions <!-- optional -->

## Architecture highlights <!-- optional -->

## Database migrations <!-- optional; required when the change adds one -->

## Self-host impact <!-- optional; required when there is any -->

## Security and trust model <!-- optional -->

## Provider configuration <!-- optional -->

## Related or new documentation <!-- optional -->

## Reviewer notes <!-- optional -->

## Validation <!-- optional -->
```
