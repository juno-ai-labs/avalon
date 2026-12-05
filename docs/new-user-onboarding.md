# New-user onboarding

Rally guides each person through personal appearance, then helps organization
creators add teammates. Setup asks for no connection and starts no Canvas: it
ends on the Canvases home, which shows the Marketplace to someone with no
Canvas. Existing accounts are exempted when the migration runs. This
ships directly for newly created accounts, with no feature flag.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/contracts/src/onboarding.ts` | Account appearance and scoped journey contracts; the selectable connector ids, derived. |
| `packages/contracts/src/connector-connection-card.ts` | Where those connector ids originate — the catalog the journey enum derives from. |
| `packages/db/migrations/0099_account_onboarding.sql` | Global identity preferences and regional projections; existing-account exemption. |
| `apps/api/src/services/account-onboarding-service.ts` | Revision-checked account saves. |
| `apps/api/src/services/platform-onboarding-service.ts` | Narrow profile projection through the existing regional identity bridge. |
| `apps/api/src/durable-objects/onboarding-journey.ts` | WorkspaceDO-owned per-person setup progress. |
| `apps/api/src/services/onboarding-journey-service.ts` | Membership, eligibility and completion checks. |
| `apps/api/src/routes/onboarding.ts`, `workspace.ts` | Identity and workspace API boundaries. |
| `apps/desktop/src/renderer/lib/account-profile-editor.ts` | Account-scoped immediate drafts and serial revision-checked autosave. |
| `apps/api/src/services/organization-name-suggestion.ts` | The organization name prefilled at creation, read from the email domain's homepage and cached per domain. |
| `packages/db/migrations/0123_organization_name_suggestions.sql` | The per-domain suggestion cache. |
| `apps/api/src/lib/html-metadata.ts` | Reading `<title>` and `<meta>` out of page source; shared with site social previews. |
| `apps/desktop/src/renderer/screens/create-organization.tsx` | The create-organization card, shared by the Mac app and the browser. |
| `apps/desktop/src/renderer/screens/guided-onboarding.tsx` | Recording the introduction, personal setup, and adding teammates. |
| `apps/desktop/src/renderer/components/invite-emails.tsx` | The email-chip field, its validation, and adding a list as members; shared with the account menu's **Add new member** dialog (`add-members-dialog.tsx`). |
| `apps/desktop/src/renderer/components/personal-avatar.tsx`, `styles/onboarding.css` | Appearance and reference-derived motion. |

## How it works

There are no introduction screens: a signed-out person goes straight to
sign-in. The account still carries an `introduced` flag, because signup
completion waits on it, so an eligible account that has not recorded it shows
"Opening Rally" while the app saves it, with a retry if the save fails. The
account gate optionally notifies its host when account-read or introduction-save
recovery is actionable, so a native loading cover cannot hide Retry.
Existing [workspace discovery and invitation acceptance](multiple-workspaces.md)
choose the regional workspace. Everyone starts at personal setup. A creator
then adds teammates, a step that can be skipped. Connectors are not part of
setup: a template that needs one shows its connection card in its own Canvas,
the rail offers Google to a member who has not connected it
([`desktop-shell.md`](desktop-shell.md)), and every connector lives in
Settings → Connections.

WorkspaceDO migration 34 adds `onboarding_journeys`, keyed by regional user ID.
This migration includes the persisted scoped connector selection. Deploy the identity migration
and API before releasing the desktop client or the browser; existing accounts are exempted by
the identity migration, with no feature flag.
The journey owns setup stage and revision. Creators proceed through personal
appearance, then adding teammates; members finish after personal appearance.
The store names its two refusals apart, and the API reports them as
`onboarding_revision_conflict` (another session moved first) and
`onboarding_stage_not_allowed` (the stage cannot follow the current one).

The stage `connectors` is retired on the client. It was the step that offered
the personal Gmail and Google Drive connections, between personal setup and
the step after it. The store still accepts it, because desktop builds from
before this change draw that step and ask for it. A current client never asks
for it, and has no screen for it: a journey an older build left at
`connectors` moves on by itself, as that step's Skip did, to `people` for a
creator and to the end for a member. While that save runs the person sees
"Opening Rally", with Retry if it fails.

Finishing saves `complete` and then leaves for the Canvases home through
`useOpenLanding`, replacing the journey's entry, unless the route under the
journey opens one Canvas or one Sidekick by its id (a shared link, or a
template that started a Canvas) or is a template's `/marketplace/<slug>`, which
starts its Canvas once it mounts: the person stays there. Onboarding creates
no Canvas, conversation or agent run, and starts no connector authorization.
The unshipped starter columns and removed first-task stages are not part of the schema.

Joining an organization, as its creator or an added member, seats the person
nowhere: General and the Personal Channel went with Channels. The journey ends
on the first Canvas or the Canvases home. Creating an Organization seeds no
Canvas today ([`canvas-seeds.md`](canvas-seeds.md)), so a new person lands on
the Marketplace, which the home shows while they have no Canvas. That is where
they pick their first page: its catalog order puts what a household or a group
shares first ([`desktop-shell.md`](desktop-shell.md)).

Creating an organization prefills its name. `GET /onboarding/organization-suggestion`
takes the domain of the signed-in person's email and fetches `https://<domain>/`,
following redirects by hand so every hop passes `assertSafePublicUrl`. It reads
only up to the end of `<head>` (at most `MAX_HOMEPAGE_HEAD_BYTES`) and answers
`og:site_name`, or else the `<title>` segment that matches the domain ("Acme |
Tools for builders" gives "Acme"), after dropping labels such as "Home".
Personal mail domains and RFC 2606 test names are never fetched. Every failure
answers `{ name: null }`.

Answers are cached per domain in Global D1 (`organization_name_suggestions`) for
30 days, and creating an account (Google or email sign-in) fills the cache in
the background, so the create step normally answers from one D1 read. Each read
ends in one `OrganizationNameOutcome`; every outcome but `unreachable` (a
network error, a 5xx, or a redirect loop) is cached, and the row stores which
one it was. The card opens without waiting and fills the field only while it is
empty and untouched, so the suggestion never replaces what the person typed or
a remembered name.

The **Add your teammates** page uses manual email chips separated by spaces,
commas or semicolons. Add stays enabled: invalid chips are highlighted, and
clicking Add checks every address for `something@something` before adding
anyone. Each address is added with `POST /workspace/members` and is a member at
once, with nothing to accept: someone who has never signed in gets their
account then, and their first sign-in with that address lands in the
Organization ([`workspace-member-roles.md`](workspace-member-roles.md#how-it-works)).
Before adding, it reads the active members, so retrying a lost response does
not add anyone twice. Failed addresses stay editable. When someone is added
but their "you were added" email could not be sent, the page says "Added, but
the email to … could not be sent. Tell them to sign in to Rally with that
address." and stays open. Onboarding has no
teammate discovery API.

The same field, check and send back **Add new member** in the account menu.
Every member sees it; for anyone but an administrator it is disabled with a
tooltip saying only administrators can add members, rather than hidden. It closes once every address is
added and otherwise stays open holding the addresses that failed, or showing
the same notice for anyone whose email could not be sent.

## Invariants

- Appearance is identity-owned; storing it only in a renderer would make devices
  disagree and prevent other members from seeing it.
- Existing accounts have explicit eligibility false; absence of a journey never
  forces them through a new flow. Email sign-in also starts an account
  ineligible, since most arrive as guests. Once an organization is created, or
  the person is added to (or accepts an invitation to) their first
  organization, the account becomes eligible if it is a member of no other organization here and
  holds no active binding to another deployment (a local guest relationship does
  not count), so a browser creator gets the creator journey a new Mac account
  gets. A failed create changes nothing. Eligibility is set beside the
  binding's activation once the region has committed, and a retry of the same
  create sets it again, so a write that failed the first time is repaired.
- The workspace object owns progress. Generic SQL cannot address its typed-only
  onboarding table.
- Finishing onboarding saves completion before it opens anything, and creates nothing: the first Canvas is the person's to start, from the Marketplace or a link.
- Onboarding asks for no connection. A connection is asked for where it is used, by the template or conversation that needs it, so no one is asked for their mailbox before they have seen what it is for.
- The visible email list and Add action authorize adding through the existing workspace service.
- `connectors` is a stage only older builds stop at: the Google step that
  followed personal setup from 2026-11-24 to 2026-12-05. Before WorkspaceDO
  migration 155 it meant the retired picker before personal setup; that
  migration moved rows still parked there to `profile`. `connectorIds` stays on
  the journey only because old rows hold it, and nothing writes it. Reads of a
  stored selection drop ids the catalog no longer has, so an old row stays
  readable.
- Personal setup may go to `connectors` or straight to the stage after it.
  Current clients go straight past; desktop builds that draw the Google step
  ask for `connectors`. The store must keep accepting both until no such build
  is in use.
- A current client moves a journey it finds at `connectors` on without asking
  the person anything. It must not admit the app at that stage: an unfinished
  journey would then never be completed.

## Boundary

This module owns learning progress and appearance. Authentication, workspace
creation, invite tokens, OAuth, transcript execution and permissions remain with
their existing modules. Only a Global identity credential can update appearance;
regional workspace credentials can update only their own eligible journey.

## Failure modes and limits

Failed saves preserve the current screen and offer retry. Competing revisions
refresh the appearance draft before another save. A failed identity lookup does
not lock out a valid regional workspace session. A restored workspace opens
immediately, including while the first account lookup is pending. Account providers remain mounted as background details arrive, so
exempt accounts keep their workspace and socket rather than remounting them.
Account appearance editing shows a loading status until the authoritative profile
loads; a settled failure remains an error.
On the Mac app, a missing account credential or a terminal account renewal
failure ends the complete local session and shows a native sign-in notice;
it cannot leave Account settings unavailable inside an otherwise signed-in app.
An identity without a workspace still waits for its introduction status and
retains the retry/sign-out flow. Eligible accounts still record their
introduction and resume their workspace journey when account details arrive. Workspace journey
progress also loads without replacing the app with a loading screen; only known
unfinished setup or a journey failure interrupts the workspace. While either
lookup is pending, nested conversation-admission providers keep warmed feeds
speculative, message sending disabled, and the landing's `last-route` restore
held on an opening state ([`desktop-shell.md`](desktop-shell.md#the-landing-and-the-routes)).
Completion releases admission without
reconnecting; an unfinished result replaces the workspace without first marking
its conversations opened.
Background refetch failures keep cached onboarding state. Addresses not yet
added remain in the renderer; added members remain on the server. Global account saves return independently of regional discovery and sync
notifications. Subsequent identity discovery reconciles regional projections;
equal projections do not emit repeated invalidations.

## Testing

Run API Node tests `account-onboarding.test.ts`,
`platform-onboarding.test.ts`, and `workspace-do-schema.test.ts`, plus workerd
`test-workers/onboarding-journey.test.ts`, whose retired-connector and
retired-stage cases cover reading old rows. The desktop journey itself is
covered by `src/renderer/screens/guided-onboarding.test.tsx`. Account tests apply the actual regional
migrations; journey tests apply the actual WorkspaceDO migrations in workerd.
The desktop tests use the real error-notice provider to cover editing without a
popup, rejected submissions without invitation requests, repeatable notices,
invalid chips, and the intentionally relaxed client email check.
The write-loss and profile-update mutation checks demonstrate those integration
tests fail when persistence is broken. Desktop session-gate and app-session suites
cover existing authentication and activation behavior.

Visual verification uses the isolated local Electron window. The reference
inventory is [the PRD motion audit](PRDs/2026-09-05_new-user-onboarding/motion-reference.md).
Onboarding starts no agent run and no connector authorization, so a local
stack needs no provider key and no Google OAuth client to walk the journey.

## Changelog

### 2026-12-05 — Setup asks for no connection and ends on the Marketplace

**What changed:** The step that offered Gmail and Google Drive is gone, and so
is the last step that asked "What should Rally show you from your mail?".
Setup is personal appearance, then adding teammates for a creator, then the
Canvases home, which shows the Marketplace to someone with no Canvas. A
journey an older build left at `connectors` moves on by itself. Nothing
changed in the API, the store or the schema.

**Why:** The owner asked that onboarding stop leading with Gmail. Rally is
moving to consumers, with the phone app first, and the Marketplace was
reordered in the same pull request to lead with what a household or a group
shares; seven of its thirty-seven consumer templates read a mailbox
([`desktop-shell.md`](desktop-shell.md#changelog)). The second screen a new
person saw asked for their inbox before they had seen anything Rally makes,
and the first page offered came only from mail. This reverses the 2026-11-24
and 2026-11-30 entries below, which were built for the marketing of that
month.

**Considered and rejected:** Keeping a first-page step for everyone with
general templates. The Canvases home already shows the whole Marketplace to a
person with no Canvas, on the phone as well, so the step would be a shorter
copy of the screen behind it and one more screen before it. Moving the Google
step later in the journey, which the store's transitions do not allow without
an API change that older builds would then disagree with, for a step whose
job the connection card in a Canvas and the rail's Google offer already do.
A WorkspaceDO migration to move rows off `connectors`, which older desktop
builds would keep refilling, so the client has to handle the stage anyway.
Removing `connectors` from the store and its `CHECK`, for the rebuild the
2026-11-24 entry describes and because those builds still ask for it.

**Consequences:** A new person connects Gmail only when a template or a
conversation asks, or from the rail's offer or Settings. If fewer people
connect it, that is the trade this change makes, and the place to win it back
is the moment a template needs mail, not a setup screen. The first Canvas is
no longer made for the person, so what the Marketplace shows first matters
more: that order is `CANVAS_TEMPLATE_FILES`. The public help book's Getting
started chapter and the site's home page still tell the page-from-mail story
around the corrected setup steps; they are marketing's to rewrite. The
teammates step keeps its wording, which was written for a team at work.
Once no desktop build that draws the Google step is in use, the client's
handling of `connectors` and the store's `profile → connectors` transition
can both go.

### 2026-11-30 — A first page from mail ends the journey

**What changed:** Once Gmail is connected, the last step asks "What should
Rally show you from your mail?" and starts the picked template, or the
person's own sentence, as their first Canvas. New Organizations no longer get
the seeded **Getting Started with Canvases** guide
([`canvas-seeds.md`](canvas-seeds.md#changelog)).

**Why:** The owner asked for a getting started closer to the current
marketing. The site sells one loop (connect Gmail, say what you want to see,
the page updates itself) and the audience pages already deliver it through
template links. People who signed up from the home page got a team idea wall
that never touched their mail. The template is the existing building block, so
the step reuses it rather than adding a second way to start a page.

**Considered and rejected:** A new stored stage, rejected for the reason the
2026-11-24 entry gives (a `CHECK` rebuild in every Organization object). That
entry also rejected a client-only screen because it would not resume after a
restart. Here that costs one click: a restart returns to the step before,
whose Continue or Add later leads straight back. A seed that builds from mail,
rejected because a seed runs at Organization creation before Gmail is
connected, and has no run of its own.

**Consequences:** This makes a page of one person's mail, and the Sidekick
that runs on their Gmail, every new user's first run. Who can open them is the
platform's to decide: the Canvas takes the Default Editor Audience, and
`building-live-sites` publishes connector data to the Organization and asks
the person whether to change that. Templates no longer override it
([`writing-skills.md`](writing-skills.md)). If this step ever has to resume
across restarts or be reported on, it needs a stage, and with it the `CHECK`
rebuild.

### 2026-11-24 — Connect Gmail and Google Drive after personal setup

**What changed:** A new step after personal setup offers the personal Google
Mail + Calendar and Google Drive connections, on both paths, with Skip for now.
It reuses the stage value `connectors`; WorkspaceDO migration 155 moves rows
still at the old pre-profile `connectors` stage to `profile`, replacing the
rewrite `get` did on every read.

**Why:** Product asked for new people to connect Gmail and Google Drive during
onboarding. This partly reverses the 2026-10-07 entry below: it brings back
these two connections only, after personal setup rather than before it. The
store's refusals were split into two codes here because a disallowed move was
reported as "Onboarding changed in another session", which the new transitions
made easy to hit.

**Considered and rejected:** A new stage name, which needs a rebuild of
`onboarding_journeys` to change its `CHECK`, paid by every Organization object
on its next wake. A client-only screen, which would not resume after a restart.
Bringing back the full connector picker, which product removed in October.

**Consequences:** `profile` still accepts the stage after `connectors`, so
older desktop builds keep working, and so does the fallback for a browser live
ahead of its API; that fallback can go once every API serving the browser has
this change. Rows at `connectors` written after this ships are post-profile; a
later change must not read them as the retired stage. A desktop build from
before #1129 still draws the old picker, whose Skip asks for `profile` and is
refused; such a build is too old to matter here.

PR: [#1702](https://github.com/juno-ai-labs/avalon/pull/1702).

### 2026-11-16 — Finishing setup keeps the Canvas a link opened

**What changed:** Finishing the journey leaves the person on the route under
it when that route opens one Canvas or Sidekick, and opens the Canvases home
otherwise.

**Why:** A Marketplace template link signs a new person up and starts a
Canvas before the journey covers it. Always opening the home sent them away
from the Canvas they asked for, and the same was true of a shared link.

**Consequences:** A section home (`/canvases`, `/sidekicks`, `/activity`),
`/` and `/sidekicks/new` under the journey still leave for the Canvases home;
the last creates a Sidekick as it mounts, so keeping it would make one.

### 2026-10-24 — Share the invite field with the account menu

**What changed:** The email-chip field, its `something@something` check and
the reconcile-then-send loop moved out of `guided-onboarding.tsx` into
`components/invite-emails.tsx`. The account menu's new **Add new member**
dialog uses them. The item is shown to every member and enabled only for
administrators, since the server refuses anyone else; hiding it would leave
members with no hint that inviting exists. The already-invited check now reads `/workspace/invitees` rather than
`/workspace/invitations`: the second stops at the newest 100 rows, and in a
long-lived workspace an older pending address missing from it would be invited
again, revoking the link that person already had. Both reads run together.

**Why:** Inviting people should not need onboarding or a trip into Settings,
and a second copy of the field would drift from the first on parsing,
validation or retry behaviour.

**Considered and rejected:** Reusing the Settings invite form, which takes one
address and offers a role. The ask was the onboarding list, and invitations
from the menu are always members.

**Consequences:** A change to how addresses are parsed, checked or retried now
changes both surfaces together.

### 2026-10-23 — Let creators finish typing invitation addresses

**What changed:** Invite stays enabled, and invalid addresses open a modal only
when it is clicked, before any invitation is sent. Invalid chips have a pastel
red fill. The client checks for `something@something` without requiring a dot
in the domain. Failed invitation attempts still show their error.

**Why:** During signup, entering the first letter of an address immediately
opened a modal and interrupted typing. Draft validation used the same automatic
error notice as an operational failure.

**Considered and rejected:** Opening the popup during typing or blur interrupts
editing. Disabling Invite for invalid addresses gives no explanation when a
person tries to proceed, so validation runs when they click it instead.

**Consequences:** Use the same lightweight check for chip highlighting and for
submission, including its unfinished draft. A rejected submission preserves the
addresses and opens a fresh notice on each attempt without a network request.
The invitation API owns server validation.

PR: [#1437](https://github.com/juno-ai-labs/avalon/pull/1437).

### 2026-10-13 — Prefill the organization name from the email domain

**What changed:** The create-organization card on the Mac app and in the
browser fills its name from the homepage of the person's email domain, through
a new identity route backed by a per-domain D1 cache that account creation
fills. The `<title>` and `<meta>` readers moved out of site social previews into
`lib/html-metadata.ts` so both use one copy.

**Why:** Product asked that signup suggest the organization name rather than
start empty, read at account creation and kept for 30 days. Most work addresses
sit on a domain whose homepage already names the company.

**Considered and rejected:** Returning the suggestion with `GET /onboarding`,
which gates the screen: a slow third-party homepage would have held the whole
step. Caching per user, when the answer depends only on the domain. Falling back
to the capitalized domain label when the page names nothing; it is a one-line
addition if wanted.

**Consequences:** The fetched host is chosen by whoever signs up, so every hop
must keep passing `assertSafePublicUrl`, the head read must stay bounded by
`MAX_HOMEPAGE_HEAD_BYTES` (1 MB, chosen by the product owner from the isolate
memory arithmetic in its comment), and only a validated
workspace name may leave the route. There is no timeout: nothing waits on the
read. An `unreachable` read must never be cached, or a short outage hides a name
for a month; a new outcome has to be placed on one side of that line in both the
enum and the table's check.

Shipped in juno-ai-labs/avalon#1223.

### 2026-10-12 — Remove the introduction screens

**What changed:** The three animated introduction screens are gone. A
signed-out person lands on sign-in, and an eligible account that has not been
introduced records `introduced` on arrival behind an "Opening Rally" screen,
with a retry if the save fails. This is the path the browser already took.

**Why:** The product owner asked for the app to open straight to sign-in. The
screens put three clicks in front of sign-in and showed again to new accounts
arriving through a signed-in handoff.

**Considered and rejected:** Removing the `introduced` flag along with the
screens. Signup completion telemetry (`signup_completed`) only fires for an
eligible account once the flag is set, so dropping it needs a migration and a
telemetry change for no user benefit.

**Consequences:** `introduced` now means "has reached the app", not "has seen
the introduction". Anything that stops recording it on arrival leaves eligible
accounts never counted as completed signups and their conversations unadmitted.

Shipped in juno-ai-labs/avalon#1196.

### 2026-10-07 — Connecting tools leaves the setup journey

**What changed:** The two connector pages are gone from the journey on the Mac
and in the browser. Every journey starts at personal setup; a creator then
invites teammates. The store moves a journey it finds at `connectors` to
`profile`, and no transition leads to `connectors` any more. The connector
picker's compile-time check against the journey's connector ids, and the
`onboarding` source on a pending connector authorization, went with it. The
browser also stopped showing the introduction screens and records them as seen.

**Why:** Product asked to remove connecting tools as an onboarding step on both
apps. Connections stay in Settings → Connections.

**Considered and rejected:** Dropping `connectors` from the stage enum and
`connectorIds` from the contract. Stored journeys hold both, and the read path
parses them; removing them would make those journeys unreadable.

**Consequences:** A journey stored mid-connectors resumes at personal setup,
with one revision added, so a client holding its old revision gets a conflict
and refetches. The connector enum and stored selections remain only to read old
rows.

PR: [#1129](https://github.com/juno-ai-labs/avalon/pull/1129).

### 2026-09-17 — Derive the selectable connector ids from the connection-card catalog

The journey's connector enum was a hand-kept copy of the ids in the
connection-card catalog. Fireflies was added to that catalog and to the picker
but never to the enum, so its tile was offered and then refused: the selection is
saved as one array, so a new account that chose Fireflies had every other choice
rejected with it and could connect nothing at all. The enum is now derived from
`ConnectorConnectionCardIds` plus the three identities that have no card — Custom
MCP, inbound webhook, and X — and the renderer catalog asserts at compile time
that every tile it draws is a selection the schema accepts. The alternative, just
adding `fireflies` to the list, leaves the next connector to break the same way.
A connector that must be offered in onboarding but not as a connection card needs
a second derived source rather than a return to a hand-kept list.

While picking, every tile reserves two lines for its name (`min-height: 2lh` on
the label), because a name that wraps to two lines made its entire row taller
than the rows below it. Equalizing the rows with `grid-auto-rows: 1fr` was tried
first and only holds while the grid fits: at its `max-height` the container's
height is definite, so `1fr` divides that space instead of matching the tallest
row, and the mismatch came back at exactly the length the picker actually is.
Configuring keeps intrinsic heights: those cards carry descriptions of genuinely
different lengths.

The picker's own save no longer reports a `ZodError`'s JSON to the person; it
names the field through `describeZodIssues`, per `docs/naming-a-schema-failure.md`.
Reads of a stored selection now drop ids the catalog no longer offers, so
retiring a connector cannot make an existing journey unreadable — `update` reads
before it writes, so that rejection would have cost the person the ability to see
or advance their own onboarding, not just to save a selection.

### 2026-09-09 — Keep pending onboarding from admitting conversations

Review confirmed that mounting the workspace early also mounted its feed consumer,
which could mark a conversation opened before an unfinished introduction or
journey replaced it. Account and workspace-journey gates now compose a separate
conversation-admission context around the pool. Lookups still run alongside
workspace rendering and warming, but pending setup cannot mark feeds opened or
send messages. Completion admits the same sockets. Account settings also shows
loading rather than an unavailable error while its authoritative profile is pending.

### 2026-09-09 — Open restored workspaces before account details

Returning users were stuck at Opening Rally while the Global account lookup and
its credential refresh or retries completed. An existing workspace session now
admits the workspace immediately and refreshes account details in the background.
Keeping the provider tree stable avoids reconnecting the workspace when the
lookup succeeds; profile editing waits for authoritative data to avoid saving a
placeholder profile. We removed the initial network dependency instead of adding
a timeout. Accounts without a workspace still wait for introduction status, and
known incomplete introductions and workspace journeys remain enforced. Journey
progress also loads in the background so completed eligible accounts do not flash
a second loading gate.

### 2026-09-09 — Keep workspace access stable through identity retries

The account gate now retains its authenticated-workspace fallback while a failed
identity lookup retries. React Query clears the current error during a refetch;
using that error alone switched back to Opening Rally, unmounted the workspace,
and caused its next initial socket sync to retry the account query again. The
query's recorded error timestamp preserves the fallback within its account cache
scope without disabling profile refreshes or exempting unaffiliated identities.
Future changes must preserve access through retries without bypassing the first
lookup or admitting an identity that has no workspace session.

### 2026-09-09 — Finishing lands on the first work stream

Finishing used to set the hash to `/workstreams/new`. It now leaves through
`useOpenFirstWorkstream`, which replaces the journey's entry and resolves to
the first sidebar work stream, so a member joining a workspace that already
has conversations enters one rather than an empty draft; a creator's empty
workspace still opens the composer. The rule and the reason are in
[`pinning.md`](pinning.md#2026-09-09--every-leaving-screen-opens-the-first-work-stream).

### 2026-09-08 — Save profile changes immediately and move personal appearance to Account

Account settings now uses compact settings rows for name, initials and color,
with a small live avatar and no Save action. The onboarding editor keeps its
guided layout. Both use the same revision-checked account save path; the
oversized onboarding preview no longer appears in Application.

### 2026-09-07 — Remove unshipped starter storage

The first-task design was removed before release, so no production journey needs
its starter IDs, prompt or example/skipped stages. Removed those fields and
collapsed the two unshipped migrations into version 34. Keeping compatibility
for a design that never shipped would permanently enlarge the storage contract.

### 2026-09-07 — Introduce guided account and workspace onboarding with shared account appearance

New creators need setup guidance while invited members need a shorter path.
The flow reuses existing workspace, connector and agent authorities so onboarding
cannot become a second execution system. Server-owned identity appearance replaces
per-session choices; WorkspaceDO owns resumable progress and the starter request.
The installed Grok Bot animation implementation supplies motion parameters, while
Rally retains its own artwork and actual workstream lifecycle. Future work must
preserve these ownership and replay boundaries.

The initial implementation showed the tour after login and only offered avatar
shape and color. The integration moves the three product introductions before
sign-in and adds editable name and initials to the account-owned presentation.
Google sign-in preserves a chosen name. The imported WorkspaceDO migrations
follow the existing search migration, rather than reusing its released version.
Settings marks prefilled fields as saved so they do not block Escape; unsaved
edits still prevent accidental closing.

The earlier generic scenes and question-first examples delayed the payoff and
could make the chosen user avatar look like a configured bot. The replacement
shows one result evolving across private thinking and shared contribution, then
offers those same actions in the real work stream. Copy-only tour instructions
were rejected in favor of the existing review, participant and composer controls.
The original setup order is retained with direct skip paths; the proposed larger
reordering and server-synced pre-submit task drafts are not introduced here.
Future changes must preserve explicit sends and private-child boundaries.

The first introduction depicts two humans and Rally in one shared message feed,
with right-aligned solid person-colored message bubbles and names above them,
left-aligned Rally replies without a message bubble, and a short welcome-session
draft. The simplified preview omits the sidebar. Each human message is followed
by a Rally reply. The resulting file uses the shared ResourceEmbedCard, with a
small local example preview when opened, instead of a separate onboarding card
style. The conversation reveals each alternating turn in sequence, followed by
the embed, using the shared motion timing. It plays once per scene visit,
reserves layout space to prevent jumps, and shows all content immediately with
reduced motion. The previous conversation/document split obscured how teammates
actually work with Rally. Messages are limited to three visible lines; keep this
introduction readable without expanding it into a full application walkthrough.

The second introduction shows only a simplified sidebar. New workstreams appear,
and incoming human messages or Rally responses travel in from the right and
fall into their destination row. These use the same message classes as screen
one: names above blue Aspen and magenta Harper bubbles, with unbubbled Rally
replies and a monochrome mark. Only after the message lands does that stream
move to the top, connecting new activity to the changed order. Stable row
identities let transforms animate the changing activity order. Reduced motion
shows the final populated sidebar immediately.

The third introduction animates the actual sequence: a completed Main reply,
Start substream, review of initial context, then a private Feedback questions
branch where Aspen asks Rally for a useful file. The middle sidebar retains Main
above the child. The result uses the shared embed card and message styling.
Nothing animates back into Main, because results are not automatically shared.
Reduced motion shows the completed private conversation immediately.

Personal setup is limited to color, name, and initials: shape selection was
removed from the shared onboarding and Settings appearance editor. The avatar
uses the standard circle; the existing wire field remains fixed to circle for
compatibility.

Setup finishes in New. The guided first-task screen, its starter endpoint and
prompt claim, and the in-stream coaching components were removed. Creators set
appearance before invitations so inviting or skipping goes directly to New.
Members finish after appearance. Completion no longer requires an agent run; old
unfinished example journeys complete on read without deleting their existing
workstreams.

The invite page accepts typed or pasted addresses separated by whitespace,
commas, or semicolons and turns them into removable chips. It deduplicates
addresses, retains failed invitations for retry, and includes an unfinished
address when Invite is clicked. Calendar discovery controls were removed from
this page to keep the invitation step focused on explicit recipients.

Connector setup presents workspace connections first and personal connections
second. Each page filters providers, authorization actions, and connected status
by scope. Workspace copy states that all members can use the granted access;
personal copy distinguishes owner-only connection use from results posted into a
shared stream. Skipping workspace connections still opens the personal page.
Both pages remain inside the existing connectors journey stage.
