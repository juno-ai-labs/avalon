# Unclaimed accounts

On the Expo client, a person can open Rally and start typing with no sign-in.
The first launch makes an **unclaimed account**: a `users` row with a
placeholder address `<user id>@rallywithai.internal`, a random secret held in
the iOS Keychain as its only sign-in method, and a "Personal" Organization the
account owns. When the person does something that needs a real identity
(sharing, adding people, connecting an account, a second Organization), Rally
asks them to sign in with Apple, Google or email, and that sign-in **claims**
the account in place: the same user id, Organization and Canvases, now with the
real address.

The account is not a guest. It owns its Organization outright, on the normal
plan and trial, so every existing permission rule applies unchanged. Only the
flag `users.unclaimed_at` sets it apart. Expo only: desktop and the plain
browser never make one.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/contracts/src/mobile-device.ts` | `MobileDeviceSignInSchema`, `mobileDeviceClientData` (the one definition of what App Attest signs), `UNCLAIMED_EMAIL_DOMAIN`, `isUnclaimedEmail`, the refusal codes. |
| `apps/api/src/services/unclaimed-account-service.ts` | The deployment policy, admitting a new device, creating and restoring an account, `ensureOrganization`, `moveOrganization` and `retire`. |
| `apps/api/src/services/held-sign-in-service.ts` | Holding a first-time identity for the app's attempt, spending its ticket, and purging expired ones. |
| `apps/api/src/services/login-identity-service.ts` | `isNewIdentity`, and `attachToUnclaimedAccount`, which writes a held identity onto the unclaimed account. |
| `apps/api/src/services/apple-device-attestation.ts` | Verifies App Attest attestations, queries and sets DeviceCheck bits, verifies StoreKit `AppTransaction` JWS. Apple's root certificates are embedded; no dependency. |
| `apps/api/src/routes/browser.ts` | `POST /browser/mobile/device` (sign in with the secret), `claim` on `/google/start`, `/apple/start` and `/email/start`, the held ending of their callbacks and redeem, and `POST /browser/mobile/claim` (finish with a held or handoff ticket). The `/api/:workspaceId/*` adapter refuses claim-required routes. |
| `apps/api/src/services/browser-session-service.ts` | `CLAIM_REQUIRED_ROUTES` and `requiresClaimedAccount` (the single list of gated routes), `readClaimed`, `unclaimedRefusal`, and `unclaimed: true` in the described session. |
| `apps/api/src/durable-objects/workspace-do.ts`, `services/canvas-service.ts` | `canvasSetArtifactAudience` (the agent's tool) and `CanvasService.setAudience` (the app) refuse "anyone with the link" for an unclaimed account. |
| `apps/api/src/services/email.ts` | Never sends mail to a placeholder address. |
| `apps/api/src/middleware/auth-body-limit.ts`, `worker-events.ts` | `deviceProofBodyLimit` for `/mobile/device`; the scheduled `purge_expired_held_sign_ins`. |
| `apps/mobile/src/device-integrity.ts`, `modules/rally-device-integrity/` | The Keychain secret, Apple's proofs, `deviceSignInRequest`, `markSignedInDevice` and `retireDeviceAccount`. |
| `apps/mobile/App.tsx`, `src/protocol.ts`, `src/SettingsScreen.tsx`, `src/Sidebar.tsx` | The `device-sign-in` command, retry and retire handling, the sign-in prompt, and the "Sign in" rows in Settings and in the sidebar below Home. |
| `apps/browser/src/entry.tsx`, `mobile.tsx`, `mobile-sign-in.tsx`, `mobile-bridge.ts` | The page side: boot screen while waiting, `/mobile/device`, the `claim` attempt on the system-browser sign-in and handing a held ticket to the app, `/mobile/claim`, and `offerSignInFor`, which turns any `sign_in_required` refusal (from `browserRequest` or a mutation) into `sign-in-required` for native. |
| `packages/db/migrations/0138_unclaimed_accounts.sql` | `users.unclaimed_at`, `unclaimed_device_claims`, `held_sign_ins`, and the `claim_*` columns on `oauth_states` and `email_login_challenges`. |

## How it works

### First launch and restore

The shell declares the `device-sign-in` capability. A signed-out page in that
shell shows the boot screen and posts `signed-out`. Native answers with
`deviceSignInRequest()`:

- The secret is always sent alone first. A known one restores its account:
  the server looks up `sha256(secret)` as a `device` identity in
  `user_login_identities` on a user that is still unclaimed. A restore never
  reads the creation policy and never calls Apple.
- No secret: the app makes 32 random bytes (base64url), saves them with
  `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, and sends that alone too. With the
  policy at `attested` the server answers 401 `device_attestation_required`,
  and native gathers Apple's proofs (below) and asks once more; a device that
  cannot attest answers `device-sign-in-unavailable`. With the policy `off`
  the answer is 403 at once, so a deployment that makes no accounts never
  waits on Apple.
- No secret and the "retired" flag set: native sends
  `device-sign-in-unavailable`, and the page shows the normal sign-in.

A refusal (any 4xx) shows the normal sign-in. Anything else, such as no
network or a server fault, shows **Try again** with **Sign in instead** beside
it: for a returning account the secret may be the only way back to its work,
so a passing failure is never turned into a sign-in wall.

The page posts the request to `POST /browser/mobile/device`. The response sets
the ordinary browser cookie and names the Organization, and the page enters it
directly, at the composer, with no picker.

Creating an account is one D1 batch: the `users` row (name "Rally user",
`unclaimed_at` set), the `device` identity, and one `unclaimed_device_claims`
row per signal. Then `ensureOrganization` makes the "Personal" Organization
through `PlatformOnboardingService.createWorkspace`, with the user id as the
operation id, so a retry or a launch after a half-finished one completes the
same Organization. The bearer session that path returns is revoked at once.

### Apple's proofs

With the policy at `attested`, a new secret must come with these, gathered
only once the server has asked for them:

1. **App Attest.** A fresh key's attestation over the SHA-256 of
   `mobileDeviceClientData`: a version tag, the secret, the DeviceCheck token
   and the app transaction, one per line, an absent one as an empty line. The
   server hashes the request's own fields the same way, so a proxy cannot drop
   or swap any proof without breaking the attestation.
2. **DeviceCheck.** The server queries the device's two bits. `bit0` set means
   this device already made an unclaimed account, so the request is refused
   with `device_already_used`. After a successful create, the server sets `bit0`.
   `bit1` is kept as Apple holds it and unused. The bits are held by Apple per
   device and developer team, so they survive app deletion, reinstall and an
   erase of the device; only Rally can clear them.
3. **AppTransaction** (optional). The StoreKit download record's
   `appTransactionId` names the Apple Account across devices and reinstalls,
   from iOS 18.4. It is recorded when present and never required, since a
   build Xcode installed has none Apple signed.

The App Attest key id and the `appTransactionId` are the `unclaimed_device_claims`
rows. Their primary key `(signal, value)` makes a second account from the same
key or Apple Account fail the batch, which answers `device_already_used`.

The Keychain secret is the first layer: it survives app deletion on iOS (the
Keychain is not cleared with the app), so a reinstall restores the same account
without any Apple call at all.

### Claiming

When the person asks for a gated action, the server answers 403
`sign_in_required` ("Sign in to do this. Your Canvases stay with you."). The
page posts `sign-in-required` to native, which offers **Sign in**.

From an unclaimed account, native opens the system-browser sign-in with
`#claim=1`. The sign-in page drops the flag from the address and sends the
app's attempt id and PKCE challenge, which its path already carries, as
`claim` with `/google/start`, `/apple/start` or `/email/start`. The start
stores them on the sign-in (`claim_attempt_id` and `claim_code_challenge` on
`oauth_states` or `email_login_challenges`). Nothing in them is secret.

When that sign-in finishes with an identity new to Rally (`isNewIdentity`: no
account has its sign-in, its address, or its Google subject), no account is
made and no browser is signed in. The identity is **held** in `held_sign_ins`
under a ticket in the handoff ticket's shape. A Google or Apple callback
returns to the sign-in page with the ticket in the fragment; an email redeem
answers `{ mobileTicket }`. Either way the page hands the ticket to the app.
An identity Rally already knows ends as it always has: a browser session, then
**Continue to Rally** and a handoff ticket.

`POST /browser/mobile/claim` first refuses a cookie whose account is no longer
unclaimed (409 `account_already_claimed`), before spending any ticket. A held
ticket is spent with the attempt's verifier, and only then
`attachToUnclaimedAccount` writes the identity onto the cookie's account in
one batch: address, name, avatar and (for Google) `google_subject`, clearing
`unclaimed_at`, adding the login identity and verified address, and deleting
the `device` identity. An identity that another account took meanwhile breaks
a unique constraint and rolls the batch back: 409 `sign_in_already_used`, and
signing in again switches to that account. Any other ticket is a handoff
ticket, and the app switches to that person (below). The same batch ends every
session the account held, workspace sessions included, since each was proved
only by the Keychain secret; their open sockets are told after it commits. This
browser then gets a new identity session and cookie, and the page reloads
under it. Registering
that session joins Canvases already shared to the address
(`claimScopeInvitations`), as any sign-in does.

This is the only step where the unclaimed account's cookie, the ticket and
the verifier meet, which is why the identity is attached here and not when
the sign-in is verified. Whoever finishes a sign-in receives its ticket, so
someone who confirms a sign-in another person started gives that person
nothing.

On success native calls `retireDeviceAccount()`: the secret is deleted and the
retired flag set, so this device never makes another unclaimed account. When
the page reports a signed-in account that is not unclaimed, native only sets
the flag (`markSignedInDevice`): a secret it still holds is kept, because until
a claim or switch moves its work, that secret is the only way back to it. So
signing out of a real account returns to the unclaimed account if the device
still has one, and to sign-in if it does not.

### Switching to an account that already uses Rally

If the sign-in already uses Rally, it stays that person's account. They have
just proved who they are, so the route signs this browser in as them instead: a new identity
session and cookie, every session of the unclaimed account ended, and the `device` identity
deleted (`retire`), so the Keychain secret no longer restores anything. The
answer carries `organization` when one moved, and the page starts again there
with a full navigation, as switching Organizations does; with none, it starts
at the root, which restores the person's last Organization.

### Moving the Organization

`moveOrganization` runs first, while the unclaimed account is still a member.
Before anything else it fixes the destination: one conditional write sets
`users.unclaimed_moving_to` to the person, and only while it is empty or
already names them. Of two switches racing to different people only one sets
it, so only one is ever admitted; the other answers 409
`unclaimed_account_moving`, and so does a claim in place from then on. The same
switch retried finds its own value and carries on.

An Organization with no Canvas and no Sidekick stays behind, so someone who
signs straight into their own account does not gain an empty "Personal".
Otherwise:

1. `WorkspaceService.admitAccount` adds the person as an owner by their user id,
   with no "you were added" email. It is the same write `addMember` makes once
   it has found someone by address; by id, an address the account never
   verified cannot stop it.
2. `WorkspaceDO.handOffMemberWork`, acting as the unclaimed account, shares
   each Canvas it made that only named people open with the person, and makes
   each Sidekick it wrote Organization-wide; acting as the person, it then
   claims each Sidekick's run-as. Organization-wide Canvases need nothing,
   since every member sees them. A Sidekick goes Organization-wide because that
   is the only audience that lets an owner manage it, which claiming run-as
   needs; in a Personal Organization with one member that changes who sees it
   for nobody.
3. `removeMember`, acting as the person, removes the unclaimed account.

Nothing rewrites a user id: each step is the product's own write with its own
guards. The unclaimed account stays the author and creator of what it made,
for history; its pins, read state and personal memory do not move.

Then the device is retired, before the new session is made, so a failure after
that point means signing in again, never a secret restoring an account whose
work has moved out.

## Invariants

- **No account is merged into another or deleted.** A claim writes onto the
  unclaimed account an identity no account holds. A sign-in Rally already
  knows keeps its own account, though the app started it to claim, and the
  browser switches to it; only the unclaimed Organization moves, as a
  membership change.
  Guard: "switches to a sign-in that already uses Rally, taking the
  Organization and its work with them" in `apps/api/test/unclaimed-accounts.test.ts`.
- **An empty unclaimed Organization does not move.** Guard: "leaves an empty
  Organization behind when switching".
- **An unclaimed Organization moves to one person only.**
  `unclaimed_moving_to` is set before anyone is admitted, by a write only one
  destination can win, and `attachToUnclaimedAccount` refuses once it is set.
  Guards: "moves an unclaimed Organization to one person only" and "attaches a
  second identity to nothing once the account is claimed or its work is
  moving".
- **A restore writes its session only while the secret still signs in to an
  unclaimed account**, in the same statement (`createDeviceIdentitySession`,
  the precondition password sign-in already uses). A claim that commits between
  the restore's lookup and its insert leaves no session; the restore answers
  401 `device_sign_in_ended` and the app shows sign-in. With the claim's own
  revocation, neither order leaves a secret-proved session on a claimed
  account. Guard: "makes no session from the secret once a claim has
  committed".
- **An unclaimed account never claims or moves to itself.** Its cookie cannot
  get a handoff ticket (`/mobile/handoff` reads the session with
  `readClaimed`), `/mobile/claim` refuses a ticket for the account itself, and
  `moveOrganization` refuses the same id before writing `unclaimed_moving_to`.
  Otherwise the secret alone could fix a destination no one can finish and
  lock out every later claim. Guard: "never moves an unclaimed account to
  itself".
- **A failed move retires nothing.** The route answers 502
  `unclaimed_organization_move_failed` before ending the unclaimed session or
  its Keychain sign-in, so the work stays reachable, and signing in again
  retries the move; each of its steps is safe to repeat. Guard: "keeps the
  unclaimed account and its work when the move fails".
- **A held identity is attached only at `/mobile/claim`.** Verifying a
  sign-in never changes an unclaimed account, since nothing there proves the
  person who verified holds its cookie. Guard: "gives an unclaimed account
  nothing when someone else finishes a sign-in it started".
- **A held ticket is spent like a handoff ticket**: once, before expiry, with
  its attempt's verifier, and only after the cookie's account is checked to be
  unclaimed. Guards: "spends a held sign-in once, before it expires, with its
  attempt and verifier" and "spends a held sign-in only with its verifier, on
  an account still unclaimed, for an identity still new".
- **No session from before a claim or switch outlives it.** Each was proved
  only by the Keychain secret, and a claim lifts `unclaimed_at` for the whole
  account, so a copied cookie would otherwise act as the person who signed in.
  Guards: "claims the account in place" and "switches to a sign-in that
  already uses Rally", each with a second session from the same secret.
- **A held email challenge is spent by expiring it.** Its table requires a
  redeemed row to name a user and session, which a held sign-in has neither
  of; the expiry purge then deletes it. No guard of its own: the table's
  CHECK refuses the alternative outright.
- **A real sign-in never deletes a held secret.** Only a claim, a switch or a
  refusal does. Guard: "keeps a held secret when a real account signs in" in
  `apps/mobile/src/device-integrity.test.ts`.
- **Every identity-bound route is in `CLAIM_REQUIRED_ROUTES`**, or refuses by
  itself (`readClaimed` for `/workspace/create` and `/oauth/approve`; the
  Durable Object and `CanvasService.setAudience` for a public artifact
  audience). The path is matched as the router decodes it, so a
  percent-encoded letter does not slip past. Every `POST`, `PUT` or
  `PATCH` under `/connections` is refused as one family, so a new connector
  route is covered. Any other new route that sends mail, shares or invites
  must join the list, or an unclaimed account can do it anonymously. Guard: "refuses sharing, adding
  people, connecting and another Organization" and the workerd test "refuses an
  unclaimed account opening its artifacts to anyone with the link".
- **No mail goes to `rallywithai.internal`.** `sendEmail` returns "skipped" for
  it. `.internal` is reserved by ICANN and never resolves, and the address
  holds a random id nobody else can learn, so invites and shares need no
  check of their own. Guard: "sends nothing to a placeholder address".
- **A restore needs only the secret; a create needs every proof the policy
  asks for.** A known secret skips Apple and the policy entirely, which keeps
  launch fast, works when Apple is down, and means a policy mistake can stop
  new accounts but never lock out existing ones. Guard: "restores an existing
  unclaimed account whatever the creation policy says, without asking Apple".
- **`unclaimed_device_claims` has no foreign key and rows are never deleted.**
  Deleting or claiming an account must not free its device or Apple Account to
  make another. Guard: the attested test "sends a person who already had an
  unclaimed account on this device or Apple Account to sign in", which claims
  the first account and still refuses its key.
- **`unattested` is development only.** Outside `APP_ENV=development` it
  answers 503 `unclaimed_accounts_misconfigured`. Guard: "refuses to skip
  Apple's proofs outside development".

## Boundary

Owns: the unclaimed flag, the `device` login provider, the device claims table,
the two routes, the gated-route list, and the native secret.

Depends on: `AuthService.redeemLoginTicket` and `createIdentitySession`
([`browser-sessions.md`](browser-sessions.md)),
`PlatformOnboardingService.createWorkspace`, the mobile sign-in handoff
([`mobile-canvas-client.md`](mobile-canvas-client.md#system-sign-in-and-production-rollout)),
and Apple's DeviceCheck API.

Does not: reuse the guest shell (an unclaimed person is an owner, not a guest);
give any special quota (normal plans and trials apply); merge two real
accounts; run on desktop or the plain browser; record signup or
`authentication_completed` telemetry for an unclaimed account or its claim.
A switch records nothing either: its handoff ticket was issued for the browser,
which records no sign-in method. A funnel that needs these adds events here.

## Failure modes and limits

- **Policy off** (the production default until set): a new secret gets 403
  `unclaimed_accounts_disabled`; the page shows normal sign-in.
- **Missing App Attest app id or DeviceCheck key** with `attested`: 503
  `app_attest_not_configured` or `device_check_not_configured`.
- **A proof missing**: 401 `device_attestation_required`. Native retries once
  with fresh proofs (`forceProofs`), then falls back to sign-in.
- **A proof that fails** answers its own code: `app_attest_chain_invalid`,
  `app_attest_nonce_mismatch`, `device_check_token_rejected` and the rest in
  `apple-device-attestation.ts`, and the page falls back to sign-in. Apple
  unreachable is 502 `device_check_request_failed` (`fetch_failed` when no
  answer came at all), and the page offers Try again.
- **A step of the move refused**: the rest go on, and the log reads
  `unclaimed_organization_hand_off_refused` with each step and code. A Canvas
  left unshared still opens for the person, an owner; a Sidekick left running
  as the unclaimed account stops at its next run, as one whose requester left.
- **The Organization object learns of the removal late**: membership reaches it
  through the delivery queue, so for a short while it may still list the
  unclaimed account as a Sidekick delegate. The run-as check before each run
  reads it again.
- **Repeat device or Apple Account**: 409 `device_already_used`. Native retires
  the device and offers sign-in.
- **Setting `bit0` fails after create**: the account exists; the log reads
  `unclaimed_device_check_mark_failed` with the code. That device could make
  one more account after an erase, which clears the Keychain; the App Attest
  claim does not help there, since the app makes a new key.
- **Two launches racing on one secret**: the identity insert loses for one;
  it restores the winner's account.
- **Parallel first launches from one device**: DeviceCheck has no
  test-and-set, and `bit0` is set after the account is made, so requests that
  all read `bit0` before the first sets it each make an account. Each needs a
  fresh App Attest key, which a modified client can make freely; the App Store
  transaction, when sent, still limits the Apple Account to one. Accepted
  for now: a burst needs a modified client, and closing it would mean
  requiring the App Store transaction, which Xcode installs lack.
- **Two claims racing on one account**: the second attach matches no
  unclaimed account and changes nothing; `/mobile/claim` answers
  `sign_in_already_used` or `account_already_claimed`. Two switches racing to
  different people: one fixes `unclaimed_moving_to` and the other answers
  `unclaimed_account_moving`.
- **A switch that failed after admitting its person** leaves that person an
  owner beside the unclaimed account. Only they can finish it, by signing in
  again; a different account, or a claim in place, is refused.
- **A sign-in that does not finish in time**: a held ticket lives
  `LOGIN_TICKET_TTL_MS` (2 minutes) and the OAuth state 10 minutes, as for any
  mobile sign-in. A ticket never claimed holds a name and address until the
  five-minute scheduled `purge_expired_held_sign_ins` deletes it after expiry.
  Apple sends a first-time name only once, so it is lost with the ticket.
- **Orphans**: a switch leaves the unclaimed `users` row, and an empty
  "Personal" Organization when nothing moved; a lost or erased device leaves
  its account and Organization. Nothing reaps them yet.
- **Body limit**: `deviceProofBodyLimit` is 32 KiB, sized above an App Attest
  object (about 5 KiB base64) plus a JWS. The number is the team's to set.
- **Swift not compiled in CI**: the native module builds only in an EAS or Xcode
  build. An EAS iOS Simulator build compiled it for arm64 and x86_64 with no
  warnings, but Simulator cannot run App Attest, DeviceCheck or
  AppTransaction, so the calls themselves are untested until a device build.
  Their failures are recorded as `device_integrity_failed` with a code.

## Testing

- `apps/api/test/unclaimed-accounts.test.ts` (Node, migrated sqlite, a real
  `WorkspaceDO` per Organization): create and restore, policy off, `unattested`
  outside development, attested repeat signals with Apple mocked, restore under
  any policy, claim in place by email and the shares it joins, a sign-in
  someone else finished, held tickets (verifier, attempt, expiry, replay, a
  taken identity, a claimed account), the switch with the Organization's move
  (a private Canvas, a personal Sidekick, an existing account with no verified
  address), a second switch after a failed first, an empty Organization left
  behind, gated routes, skipped mail.
  `creatingWorkspaceObjectBinding`'s second argument names the object methods
  the route reaches.
- `apps/api/test/login-identity-service.test.ts`: Google and Apple attach, an
  identity Rally already knows left alone, and no attach once claimed or
  moving. `apple-sign-in.test.ts`: a
  first-time Apple sign-in held, with no account and no cookie.
- `apps/api/test/apple-device-attestation.test.ts`: the verifiers against real
  attestation and JWS shapes, with a generated root standing in for Apple's,
  including a forged leaf beside the real intermediate, a non-CA issuer, a
  missing leaf marker, a longer chain and a non-ES256 JWS.
- `apps/api/test-workers/canvas-artifact-access.test.ts` (workerd): the public
  audience refusal when the person asked, and the Organization in its place
  for a skill's default. Workerd suites declare their own `users` table; one that
  does must include `unclaimed_at`, or `BrowserSessionService.resolve` fails
  with "no such column".
- `apps/mobile/src/device-integrity.test.ts`: the client-data hash, omitted
  proofs, secret creation, `deviceSignInRequest` (secret alone, proofs on
  request), `markSignedInDevice`, `retireDeviceAccount`.
  `apps/mobile/src/protocol.test.ts`: the bridge messages. Set
  `randomBytes.next` in each test that creates a secret; the fake keeps the
  last value.
- Verified visually against a local stack with `MOBILE_UNCLAIMED_ACCOUNTS=unattested`:
  the boot screen while waiting, the Canvases list of the new Organization
  after `device-sign-in`, restore by the same secret, the 403 on an invite, and
  a switch to the local development account landing in the moved Organization
  with its Canvas.

## Regional impact

Unclaimed accounts exist only on Global (`IDENTITY_REGION`); `signIn` on any
other deployment answers 409 `global_identity_required`. The Organization is
made on Global too. The Apple keys and the policy key are Global-only
variables.

## Security and trust model

The secret is a bearer credential: whoever holds it is the account, and it
does not expire. Native hands it to the first-party page in the WebView, which
posts it to `/browser/mobile/device`; it is the one long-lived credential the
bridge carries, so script running on the app origin could read it. Only its
SHA-256 is stored. It is not synced to iCloud Keychain or restored onto another
device (`THIS_DEVICE_ONLY`). An unclaimed account cannot share, invite, connect
an account, pay, approve an MCP client or open artifacts to anyone with the
link, so a stolen secret exposes that account's own Canvases. It can still run
the agent, its sandbox and Sidekicks, as any account can. Apple's proofs bound
account creation per device and Apple Account; they do not stop a farm of real
devices, and are not meant to. A claim or switch ends every session the secret
proved, so a copied cookie never gains the identity that claims the account.
A claim in place ends them in the batch that lifts `unclaimed_at`, so the
account is never claimed while one still works; a switch leaves `unclaimed_at`
set, so a retry still reaches its revocation.

## Operations

Configuration on Global, set as [`runbook.md`](runbook.md#provider-configuration)
describes:

- `MOBILE_UNCLAIMED_ACCOUNTS` (variable): `off` (default), `attested`, or
  `unattested` (development only; the local default).
- `APPLE_APP_ATTEST_APP_ID` (variable): `TEAMID.bundle.id`.
- `APPLE_DEVICE_INTEGRITY_ENVIRONMENT` (variable): `production` (default) or
  `development`. The app's entitlement asks for `production` App Attest in
  every build.
- `APPLE_DEVICE_CHECK_KEY_ID` (variable) and `APPLE_DEVICE_CHECK_PRIVATE_KEY`
  (secret): the DeviceCheck key from App Store Connect,
  [`provider-apps.md`](provider-apps.md) has the steps.

Logs: `unclaimed_account_created`, `unclaimed_account_claimed`,
`unclaimed_account_refused` (with the signals already used), `unclaimed_device_check_mark_failed`,
`unclaimed_organization_moved`, `unclaimed_organization_hand_off_refused`,
`unclaimed_organization_move_failed` (with the code that stopped it).

## Changelog

### 2026-12-03 — Expo opens without sign-in, and a later sign-in claims the account

**What changed:** The Expo client makes an unclaimed account with its own
Organization on first launch, restores it from a Keychain secret, and claims it
in place when the person signs in: an identity new to Rally is held, with no
account, until the app presents it with the unclaimed account's cookie. A
sign-in that already uses Rally switches the app to that account and moves the
unclaimed Organization to them when it holds anything, to one destination only;
a failed move leaves the unclaimed account as it was. Identity-bound actions,
paying included, refuse it with `sign_in_required`, and an agent's default
"anyone with the link" settles for the Organization. New accounts are bounded
per device and Apple Account by App Attest, DeviceCheck and the App Store
transaction, asked for only when the server needs them. A real sign-in on the
device keeps the secret; only a claim, a switch or a refusal drops it. A claim
or switch ends every session the unclaimed account held.

**Why:** Product wants a person to open the app and type straight away. Every
sign-in screen before the first message loses people, and on a phone the
system-browser round trip is the slowest step of the first launch.

**Considered and rejected:** Reusing the guest shell. A guest has no
Organization of their own and few permissions, so an anonymous person would hit
walls for ordinary use, and claiming would mean moving their work. Owning an
Organization from the start means claiming only changes the `users` row.
Merging two real accounts' identities and memberships on claim: a far larger
change than moving one Organization by membership. Claiming by merge, where the
sign-in first made its own account and the claim moved its identities across
and deleted it: deciding that the new account was safe to delete needed a
guard reading memberships, relationship deliveries and bindings in every
region, and a wrong answer deleted a real account. Holding the identity decides
before any account exists, and works the same for any future sign-in provider.
A signed claim token that a sign-in's start carried was the version before
this: the account changed when the sign-in was verified, so anyone holding an
unclaimed account could start a sign-in for someone else's address and gain
that address once they confirmed the mail. Attaching only where the cookie,
ticket and verifier meet closes that. Refusing a sign-in that
already uses Rally was the first version, and it was a dead end: anyone who
already had an account and installed the app could never reach it there, since
an unclaimed account has no Sign out. Moving the Organization by rewriting user
ids: over a hundred columns across D1 and the Organization's own storage, with
no tooling, where adding an owner, handing work over and removing a member are
writes that already exist and keep their guards. Ordering a race on the move
by compensation (undoing an admit when a later step lost): a crash between the
steps would leave nothing to compensate from, where a destination fixed first
leaves only the right person able to finish. Revoking the sessions in a
second write after the claim: a failure between the two left them live for
good, since a retry is refused as already claimed. Keeping the presenting cookie
across a claim: every other session from the secret, and any copy of that
cookie, then became the claimed person for up to 90 days; a fresh cookie costs
one page reload. Marking claimed authority per session instead of ending them
was more state for the same result. Deleting the secret whenever a real
account signed in: a restore that failed once, followed by an ordinary sign-in,
then left the unclaimed account and its work unreachable. A special quota for unclaimed accounts: normal plans and trials already
bound use. A vendor identifier (`identifierForVendor`) as the device key: it
resets when the last app from the vendor is deleted, which a Keychain item and
DeviceCheck bits do not.

**Consequences:** Any new route that sends mail, shares or invites must be
added to `CLAIM_REQUIRED_ROUTES` or refuse on its own; connection and billing
writes are each covered as a family, the Stripe portal included, since it can
turn a trial paid. A new sign-in route must carry `claim` from its start and hold a first-time
identity rather than make an account, or a first-time sign-in from the app
becomes a separate account. Nothing may attach an identity to an unclaimed
account anywhere but `/mobile/claim`. Parallel first
launches from one device are accepted as unbounded for now. A move must fix
`unclaimed_moving_to` before admitting anyone. A claim must end every session
of the account in the batch that lifts `unclaimed_at`, and a restore may write
a session only while the secret still signs in: done after it, a failure
between the two would leave them live, and a retry stops at
`account_already_claimed`. Nothing an unclaimed session can
mint may stand in for a real sign-in at `/mobile/claim`. Native must not delete a secret
except after a claim, a switch or a refusal. Signup and sign-in telemetry do not
see unclaimed accounts or claims; a funnel that needs them must add events here. The Swift module compiles in an EAS Simulator
build, but its Apple calls need a device run before the policy is turned on. Production stays
`off` until the Apple keys are set.

Shipped in juno-ai-labs/avalon#1732.
