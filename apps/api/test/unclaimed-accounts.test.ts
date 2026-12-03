import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/app";
import { sha256 } from "../src/lib/crypto";
import { AuthService } from "../src/services/auth-service";
import { UnclaimedAccountService } from "../src/services/unclaimed-account-service";
import { attachToUnclaimedAccount } from "../src/services/login-identity-service";
import { openEmailLoginSecret } from "../src/services/email-login-service";
import { sendEmail } from "../src/services/email";
import { createTestEnv } from "./helpers/cloudflare-test";
import { migratedSqliteDatabase, sqliteD1 } from "./helpers/sqlite-d1";
import { creatingWorkspaceObjectBinding } from "./helpers/workspace-object-rpcs";

// Apple's proofs cannot be produced off a real device, and DeviceCheck is
// Apple's API: these are the only doubles. Everything else runs for real.
const apple = vi.hoisted(() => ({
  verifyAppAttestation: vi.fn(),
  verifyAppTransaction: vi.fn(),
  queryDeviceCheckBits: vi.fn(),
  setDeviceCheckBits: vi.fn(),
}));
vi.mock("../src/services/apple-device-attestation", () => apple);

const origin = "https://app.example.test";
const apiOrigin = "https://api.example.test";
let db: DatabaseSync;
let objects: ReturnType<typeof creatingWorkspaceObjectBinding>;
let policy: Record<string, string>;

function bindings() {
  return createTestEnv({ DB: sqliteD1(db), APP_ENV: "development", RALLY_DEV_AUTH: "false", AVALON_REGION: "global",
    ALLOWED_ORIGINS: origin, PUBLIC_API_BASE_URL: apiOrigin, LOG_LEVEL: "error",
    SESSION_SIGNING_KEY: "unclaimed-test-signing-key", OAUTH_STATE_ENCRYPTION_KEY: "unclaimed-test-encryption-key",
    BROWSER_APP_ORIGIN: origin, EMAIL_FROM: "Rally <login@example.test>",
    EMAIL_LOGIN_POLICY_JSON: JSON.stringify({ otpDigits: 6, ttlSeconds: 600, maxFailedAttempts: 3 }),
    WORKSPACE_DOS: objects.binding, ...policy });
}
function request(path: string, cookie?: string, body?: unknown) {
  return createApp().request(`${apiOrigin}/browser/${path}`, { method: body === undefined ? "GET" : "POST",
    headers: { origin, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, bindings());
}
const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
const secret = (fill: string) => fill.repeat(43);
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Finishes an email sign-in: the person types the code from the mail. */
async function confirmEmail(challengeId: string) {
  const row = db.prepare("SELECT delivery_payload_encrypted FROM email_login_challenges WHERE id=?").get(challengeId)!;
  const delivery = await openEmailLoginSecret(bindings(), challengeId, String(row.delivery_payload_encrypted)) as { text: string };
  const otp = /code is (\d+)\./u.exec(delivery.text)![1]!;
  return request("email/redeem", undefined, { challengeId, redemptionId: crypto.randomUUID(), method: "otp", credential: otp });
}
async function appAttempt() {
  const codeVerifier = crypto.randomUUID().replaceAll("-", "").padEnd(43, "v");
  const attemptId = crypto.randomUUID().replaceAll("-", "").padEnd(43, "a");
  return { codeVerifier, attemptId, codeChallenge: await sha256(codeVerifier) };
}

/**
 * A person signing in with email in the system browser, then handing that
 * sign-in to the app. With `claim`, the app started it from an unclaimed
 * account: an address new to Rally comes back held, with no account.
 */
async function systemBrowserTicket(email: string, options: { claim?: boolean } = {}) {
  const attempt = await appAttempt();
  const challengeId = crypto.randomUUID();
  const claim = options.claim ? { claim: { attemptId: attempt.attemptId, codeChallenge: attempt.codeChallenge } } : {};
  expect((await request("email/start", undefined, { challengeId, email, ...claim })).status).toBe(202);
  const signedIn = await confirmEmail(challengeId);
  expect(signedIn.status).toBe(200);
  const body = await signedIn.json() as { user?: { id: string }; mobileTicket?: object };
  if (body.mobileTicket) return { userId: null, proof: { ...body.mobileTicket, codeVerifier: attempt.codeVerifier } };
  const handoff = await request("mobile/handoff", cookieOf(signedIn), { attemptId: attempt.attemptId, codeChallenge: attempt.codeChallenge });
  expect(handoff.status).toBe(200);
  return { userId: body.user!.id, proof: { ...await handoff.json() as object, codeVerifier: attempt.codeVerifier } };
}

beforeEach(() => {
  db = migratedSqliteDatabase();
  objects = creatingWorkspaceObjectBinding(db, ["memberWork", "handOffMemberWork", "canvasSetAudience", "claimScopeInvitations"]);
  policy = { MOBILE_UNCLAIMED_ACCOUNTS: "unattested" };
  for (const mock of Object.values(apple)) mock.mockReset();
});
afterEach(() => { for (const database of objects.databases) database.close(); db.close(); });

it("makes an unclaimed account that owns an Organization, and restores it from the same secret", async () => {
  const first = await request("mobile/device", undefined, { secret: secret("a") });
  expect(first.status).toBe(200);
  const created = await first.json() as { user: { id: string; email: string; name: string }; unclaimed: boolean; organization: { region: string; workspaceId: string } };
  expect(created.unclaimed).toBe(true);
  expect(created.user.email).toBe(`${created.user.id}@rallywithai.internal`);
  expect(created.user.name).toBe("Rally user");
  expect(created.organization.region).toBe("global");
  expect(db.prepare("SELECT name, created_by_user_id FROM workspaces").all())
    .toEqual([{ name: "Personal", created_by_user_id: created.user.id }]);
  expect(db.prepare("SELECT role, status FROM workspace_members WHERE user_id=?").get(created.user.id))
    .toEqual({ role: "owner", status: "active" });
  // A placeholder address is never one anyone proved.
  expect(count("user_verified_emails")).toBe(0);

  const selected = await request("workspace/select", cookieOf(first), { workspaceId: created.organization.workspaceId });
  expect(selected.status).toBe(200);
  expect(await selected.json()).toMatchObject({ unclaimed: true, workspace: { id: created.organization.workspaceId, role: "owner" } });

  const again = await request("mobile/device", undefined, { secret: secret("a") });
  expect(again.status).toBe(200);
  expect(await again.json()).toMatchObject({ user: { id: created.user.id }, organization: created.organization });
  expect(count("users")).toBe(1);
  expect(count("workspaces")).toBe(1);
});

it("creates nothing while the deployment has unclaimed accounts off", async () => {
  policy = {};
  const response = await request("mobile/device", undefined, { secret: secret("b") });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: "unclaimed_accounts_disabled" } });
  expect(count("users")).toBe(0);
});

it("refuses to skip Apple's proofs outside development", async () => {
  policy = { MOBILE_UNCLAIMED_ACCOUNTS: "unattested", APP_ENV: "production" };
  const response = await request("mobile/device", undefined, { secret: secret("b") });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: "unclaimed_accounts_misconfigured" } });
  expect(count("users")).toBe(0);
});

it("sends a person who already had an unclaimed account on this device or Apple Account to sign in", async () => {
  policy = { MOBILE_UNCLAIMED_ACCOUNTS: "attested", APPLE_APP_ATTEST_APP_ID: "ABCDE12345.ai.rallywith.mobile",
    APPLE_DEVICE_CHECK_KEY_ID: "KEY1234567", APPLE_DEVICE_CHECK_PRIVATE_KEY: "pem" };
  apple.verifyAppAttestation.mockImplementation(async (input: { keyId: string }) => ({ keyId: input.keyId }));
  apple.verifyAppTransaction.mockResolvedValue({ appTransactionId: "transaction-1", bundleId: "ai.rallywith.mobile", environment: "Production" });
  apple.queryDeviceCheckBits.mockResolvedValue({ unset: true });
  apple.setDeviceCheckBits.mockResolvedValue(undefined);
  const proofs = (key: string) => ({ attestation: { keyId: key, object: "b2JqZWN0" }, deviceCheckToken: "dG9rZW4=", appTransaction: "a.b.c" });

  const first = await request("mobile/device", undefined, { secret: secret("c"), ...proofs("a2V5MQ==") });
  expect(first.status).toBe(200);
  // The attestation vouches for the secret and every proof beside it.
  const clientData = ["rally.mobile-device.v1", secret("c"), "dG9rZW4=", "a.b.c"].join("\n");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientData)));
  expect(apple.verifyAppAttestation).toHaveBeenCalledWith(expect.objectContaining({
    appId: "ABCDE12345.ai.rallywith.mobile", environment: "production", clientDataHash: digest }));
  expect(apple.verifyAppTransaction).toHaveBeenCalledWith(expect.objectContaining({ bundleId: "ai.rallywith.mobile" }));
  expect(db.prepare("SELECT signal, value FROM unclaimed_device_claims ORDER BY signal").all()).toEqual([
    { signal: "app_attest_key", value: "a2V5MQ==" }, { signal: "app_transaction", value: "transaction-1" }]);
  await vi.waitFor(() => expect(apple.setDeviceCheckBits).toHaveBeenCalledWith(
    expect.objectContaining({ teamId: "ABCDE12345", keyId: "KEY1234567" }), "dG9rZW4=", { bit0: true, bit1: false }));

  // Claimed since: its key still makes nothing new.
  const owner = (await first.json() as { user: { id: string } }).user.id;
  db.prepare("UPDATE users SET unclaimed_at=NULL WHERE id=?").run(owner);
  db.prepare("DELETE FROM user_login_identities WHERE user_id=?").run(owner);
  apple.verifyAppTransaction.mockResolvedValueOnce({ appTransactionId: null, bundleId: "ai.rallywith.mobile", environment: "Production" });
  const sameKey = await request("mobile/device", undefined, { secret: secret("z"), ...proofs("a2V5MQ==") });
  expect(sameKey.status).toBe(409);
  expect(await sameKey.json()).toMatchObject({ error: { code: "device_already_used" } });

  // A reinstall that lost the Keychain, on the same Apple Account: a fresh key, the same download.
  const sameAccount = await request("mobile/device", undefined, { secret: secret("d"), ...proofs("a2V5Mg==") });
  expect(sameAccount.status).toBe(409);
  expect(await sameAccount.json()).toMatchObject({ error: { code: "device_already_used" } });

  // An erased device: no App Store record carried over, but Apple remembers the device.
  apple.verifyAppTransaction.mockResolvedValue({ appTransactionId: null, bundleId: "ai.rallywith.mobile", environment: "Production" });
  apple.queryDeviceCheckBits.mockResolvedValue({ bit0: true, bit1: false });
  const erased = await request("mobile/device", undefined, { secret: secret("e"), ...proofs("a2V5Mw==") });
  expect(erased.status).toBe(409);
  expect(await erased.json()).toMatchObject({ error: { code: "device_already_used" } });

  // Without Apple's proofs nothing is made.
  const bare = await request("mobile/device", undefined, { secret: secret("f") });
  expect(bare.status).toBe(401);
  expect(await bare.json()).toMatchObject({ error: { code: "device_attestation_required" } });
  expect(count("users")).toBe(1);
  expect(count("workspaces")).toBe(1);
});

it("claims the account in place with a sign-in new to Rally, creating and deleting no account", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("g") });
  const unclaimed = await device.json() as { user: { id: string }; organization: { workspaceId: string } };
  const cookie = cookieOf(device);
  // A second session from the same secret, with an Organization selected: a copy of the cookie elsewhere.
  const sibling = cookieOf(await request("mobile/device", undefined, { secret: secret("g") }));
  expect((await request("workspace/select", sibling, { workspaceId: unclaimed.organization.workspaceId })).status).toBe(200);
  const person = await systemBrowserTicket("new.person@example.test", { claim: true });
  // Held: the system browser made no account and signed in no one.
  expect(person.userId).toBeNull();
  expect(count("users")).toBe(1);

  const claimed = await request("mobile/claim", cookie, person.proof);
  expect(claimed.status).toBe(200);
  const session = await claimed.json() as Record<string, unknown>;
  expect(session).toMatchObject({ user: { id: unclaimed.user.id, email: "new.person@example.test" } });
  expect(session).not.toHaveProperty("unclaimed");
  expect(db.prepare("SELECT id, unclaimed_at FROM users").all()).toEqual([{ id: unclaimed.user.id, unclaimed_at: null }]);
  expect(db.prepare("SELECT provider, user_id FROM user_login_identities").all())
    .toEqual([{ provider: "email", user_id: unclaimed.user.id }]);
  expect(db.prepare("SELECT email, user_id FROM user_verified_emails").all())
    .toEqual([{ email: "new.person@example.test", user_id: unclaimed.user.id }]);
  // The Organization is the same one, opened under a new cookie.
  expect(db.prepare("SELECT role FROM workspace_members WHERE user_id=? AND workspace_id=?")
    .get(unclaimed.user.id, unclaimed.organization.workspaceId)).toEqual({ role: "owner" });
  expect(await (await request("session", cookieOf(claimed))).json()).toMatchObject({ user: { id: unclaimed.user.id } });
  // Every session the secret proved has ended, so none acts as the person who signed in.
  for (const before of [cookie, sibling]) expect((await request("session", before)).status).toBe(401);
  expect(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id=? AND revoked_at IS NULL").get(unclaimed.user.id)).toEqual({ n: 1 });
  // The Keychain secret no longer opens it: the account signs in like any other now.
  const restore = await request("mobile/device", undefined, { secret: secret("g") });
  expect(restore.status).toBe(200);
  expect(await restore.json()).not.toMatchObject({ user: { id: unclaimed.user.id } });
  expect(count("users")).toBe(2);
});

it("restores an existing unclaimed account whatever the creation policy says, without asking Apple", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("m") });
  const { user } = await device.json() as { user: { id: string } };
  // Turned off, misconfigured, or demanding proofs: none of these touches a secret already known.
  for (const setting of [{}, { MOBILE_UNCLAIMED_ACCOUNTS: "typo" }, { MOBILE_UNCLAIMED_ACCOUNTS: "attested" }]) {
    policy = setting;
    const restored = await request("mobile/device", undefined, { secret: secret("m") });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ user: { id: user.id } });
  }
  for (const mock of Object.values(apple)) expect(mock).not.toHaveBeenCalled();
});

it("joins Canvases already shared to the address when a held sign-in claims the account", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("n") });
  const { user, organization } = await device.json() as { user: { id: string }; organization: { workspaceId: string } };
  const parentId = crypto.randomUUID();
  db.prepare("INSERT INTO scope_share_recipients(email, workspace_id, parent_id, created_at) VALUES (?,?,?,?)")
    .run("shared.with@example.test", organization.workspaceId, parentId, new Date().toISOString());
  const claim = vi.spyOn(objects.instances.get(organization.workspaceId)!, "claimScopeInvitations").mockResolvedValue([]);
  const person = await systemBrowserTicket("shared.with@example.test", { claim: true });

  expect((await request("mobile/claim", cookieOf(device), person.proof)).status).toBe(200);
  expect(claim).toHaveBeenCalledWith(expect.objectContaining({ parentId, userId: user.id, emails: ["shared.with@example.test"] }));
});

it("gives an unclaimed account nothing when someone else finishes a sign-in it started", async () => {
  // The account's holder starts a sign-in for another person's address, from their own app attempt.
  const device = await request("mobile/device", undefined, { secret: secret("p") });
  const unclaimed = await device.json() as { user: { id: string } };
  const attempt = await appAttempt();
  const challengeId = crypto.randomUUID();
  expect((await request("email/start", undefined, { challengeId, email: "victim@example.test",
    claim: { attemptId: attempt.attemptId, codeChallenge: attempt.codeChallenge } })).status).toBe(202);
  // That person confirms the mail. The ticket reaches only the browser that confirmed it.
  expect((await confirmEmail(challengeId)).status).toBe(200);

  expect(db.prepare("SELECT email, unclaimed_at IS NOT NULL AS unclaimed FROM users WHERE id=?").get(unclaimed.user.id))
    .toEqual({ email: `${unclaimed.user.id}@rallywithai.internal`, unclaimed: 1 });
  expect(count("user_verified_emails")).toBe(0);
  expect(await (await request("session", cookieOf(device))).json()).toMatchObject({ unclaimed: true });
});

/** A person who already uses Rally, with an Organization of their own. */
async function existingPerson(email: string) {
  const person = await systemBrowserTicket(email);
  const now = new Date().toISOString();
  const workspaceId = crypto.randomUUID();
  db.prepare(`INSERT INTO workspaces(id,name,slug,region,created_by_user_id,created_at,updated_at)
    VALUES (?,'Existing',?,'global',?,?,?)`).run(workspaceId, workspaceId, person.userId, now, now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,access_class,role,status,joined_at) VALUES (?,?,'member','owner','active',?)")
    .run(workspaceId, person.userId, now);
  return person;
}
const memberships = (workspaceId: string) => db.prepare(
  "SELECT user_id, role FROM workspace_members WHERE workspace_id=? AND status='active' ORDER BY user_id").all(workspaceId);

it("switches to a sign-in that already uses Rally, taking the Organization and its work with them", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("h") });
  const unclaimed = await device.json() as { user: { id: string }; organization: { workspaceId: string } };
  const workspaceId = unclaimed.organization.workspaceId;
  const organization = objects.instances.get(workspaceId)!;
  // A Canvas only its maker opens, an Organization-wide one, and a personal Sidekick.
  await organization.canvasCreate({ workspaceId, canvasId: crypto.randomUUID(), title: "Private plan",
    createdByUserId: unclaimed.user.id, authorityGeneration: 1 });
  const privateCanvas = (await organization.canvasListFor({ workspaceId, userId: unclaimed.user.id, accessClass: "member" }))[0]!.id;
  await organization.canvasSetAudience({ workspaceId, canvasId: privateCanvas, actor: { userId: unclaimed.user.id, actorRole: "owner" },
    update: { visibility: "creator", userIds: [] } });
  const sidekickId = crypto.randomUUID();
  await organization.sidekickCreate({ workspaceId, automationId: sidekickId, authorUserId: unclaimed.user.id, scope: "personal", authorityGeneration: 1 });
  const sibling = cookieOf(await request("mobile/device", undefined, { secret: secret("h") }));
  const existing = await existingPerson("existing@example.test");
  // A sign-in Rally already knows is that person's, though the app started it to claim.
  const person = await systemBrowserTicket("existing@example.test", { claim: true });
  expect(person.userId).toBe(existing.userId);
  // Added by their id, not their address: one their account never verified does not stop the move.
  db.prepare("DELETE FROM user_verified_emails WHERE user_id=?").run(person.userId);

  const switched = await request("mobile/claim", cookieOf(device), person.proof);
  expect(switched.status).toBe(200);
  expect(await switched.json()).toMatchObject({ user: { id: person.userId, email: "existing@example.test" },
    organization: { region: "global", workspaceId } });
  // The new cookie is theirs; the unclaimed one is ended, and so is the Keychain secret's sign-in.
  expect(await (await request("session", cookieOf(switched))).json()).toMatchObject({ user: { id: person.userId } });
  const ended = await request("session", cookieOf(device));
  expect(ended.status).toBe(401);
  expect(await ended.json()).toMatchObject({ error: { code: "browser_session_required" } });
  expect((await request("session", sibling)).status).toBe(401);
  expect(db.prepare("SELECT COUNT(*) AS n FROM user_login_identities WHERE user_id=?").get(unclaimed.user.id)).toEqual({ n: 0 });
  // The Organization is theirs alone, the private Canvas is on their list, and the Sidekick runs as them.
  expect(memberships(workspaceId)).toEqual([{ user_id: person.userId, role: "owner" }]);
  expect((await organization.canvasListFor({ workspaceId, userId: person.userId!, accessClass: "member" })).map((row) => row.id))
    .toContain(privateCanvas);
  expect(await organization.sidekickReadExecutionDelegation({ workspaceId, automationId: sidekickId }))
    .toMatchObject({ delegates: expect.arrayContaining([expect.objectContaining({ userId: person.userId })]) });
});

it("leaves an empty Organization behind when switching to a sign-in that already uses Rally", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("j") });
  const unclaimed = await device.json() as { user: { id: string }; organization: { workspaceId: string } };
  const person = await existingPerson("returning@example.test");

  const switched = await request("mobile/claim", cookieOf(device), person.proof);
  expect(switched.status).toBe(200);
  const body = await switched.json() as Record<string, unknown>;
  expect(body).toMatchObject({ user: { id: person.userId } });
  expect(body).not.toHaveProperty("organization");
  expect(memberships(unclaimed.organization.workspaceId)).toEqual([{ user_id: unclaimed.user.id, role: "owner" }]);
});

it("keeps the unclaimed account and its work when the move fails, so signing in again finishes it", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("k") });
  const unclaimed = await device.json() as { user: { id: string }; organization: { workspaceId: string } };
  const workspaceId = unclaimed.organization.workspaceId;
  const organization = objects.instances.get(workspaceId)!;
  await organization.canvasCreate({ workspaceId, canvasId: crypto.randomUUID(), title: "Trip plan",
    createdByUserId: unclaimed.user.id, authorityGeneration: 1 });
  const person = await existingPerson("busy@example.test");
  // The Organization object is overloaded partway through the move, after the person was added.
  const handOff = vi.spyOn(organization, "handOffMemberWork").mockRejectedValueOnce(new Error("overloaded"));

  const failed = await request("mobile/claim", cookieOf(device), person.proof);
  expect(failed.status).toBe(502);
  expect(await failed.json()).toMatchObject({ error: { code: "unclaimed_organization_move_failed" } });
  // Nothing was retired: the unclaimed cookie and the Keychain secret still open the account.
  expect(await (await request("session", cookieOf(device))).json()).toMatchObject({ user: { id: unclaimed.user.id } });
  expect(await (await request("mobile/device", undefined, { secret: secret("k") })).json())
    .toMatchObject({ user: { id: unclaimed.user.id } });

  handOff.mockRestore();
  const again = await systemBrowserTicket("busy@example.test");
  const switched = await request("mobile/claim", cookieOf(device), again.proof);
  expect(switched.status).toBe(200);
  expect(await switched.json()).toMatchObject({ user: { id: person.userId }, organization: { workspaceId } });
  expect(memberships(workspaceId)).toEqual([{ user_id: person.userId, role: "owner" }]);
});

it("moves an unclaimed Organization to one person only, even when a second switch follows a failed first", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("q") });
  const unclaimed = await device.json() as { user: { id: string }; organization: { workspaceId: string } };
  const workspaceId = unclaimed.organization.workspaceId;
  const organization = objects.instances.get(workspaceId)!;
  await organization.canvasCreate({ workspaceId, canvasId: crypto.randomUUID(), title: "Notes",
    createdByUserId: unclaimed.user.id, authorityGeneration: 1 });
  const first = await existingPerson("first.choice@example.test");
  const second = await existingPerson("second.choice@example.test");
  // The first switch admits its person, then fails before it finishes.
  const handOff = vi.spyOn(organization, "handOffMemberWork").mockRejectedValueOnce(new Error("overloaded"));
  expect((await request("mobile/claim", cookieOf(device), first.proof)).status).toBe(502);
  handOff.mockRestore();

  // Another person cannot take it from there, nor can a sign-in new to Rally claim it in place.
  const other = await request("mobile/claim", cookieOf(device), second.proof);
  expect(other.status).toBe(409);
  expect(await other.json()).toMatchObject({ error: { code: "unclaimed_account_moving" } });
  const held = await systemBrowserTicket("brand.new@example.test", { claim: true });
  const inPlace = await request("mobile/claim", cookieOf(device), held.proof);
  expect(inPlace.status).toBe(409);
  expect(await inPlace.json()).toMatchObject({ error: { code: "unclaimed_account_moving" } });
  expect(memberships(workspaceId)).toEqual([{ user_id: first.userId, role: "owner" }, { user_id: unclaimed.user.id, role: "owner" }]
    .sort((a, b) => a.user_id!.localeCompare(b.user_id!)));

  // The first person signing in again finishes it.
  const again = await systemBrowserTicket("first.choice@example.test");
  expect((await request("mobile/claim", cookieOf(device), again.proof)).status).toBe(200);
  expect(memberships(workspaceId)).toEqual([{ user_id: first.userId, role: "owner" }]);
});

it("spends a held sign-in once, before it expires, with its attempt and verifier", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("r") });
  const cookie = cookieOf(device);
  // A wrong verifier burns the ticket: the right one cannot follow it.
  const guessed = await systemBrowserTicket("guessed@example.test", { claim: true });
  expect((await request("mobile/claim", cookie, { ...guessed.proof, codeVerifier: "x".repeat(43) })).status).toBe(401);
  expect((await request("mobile/claim", cookie, guessed.proof)).status).toBe(401);
  // Another attempt's id does not reach it.
  const other = await systemBrowserTicket("other.attempt@example.test", { claim: true });
  expect((await request("mobile/claim", cookie, { ...other.proof, attemptId: "b".repeat(43) })).status).toBe(401);
  // Expired.
  const late = await systemBrowserTicket("late@example.test", { claim: true });
  db.prepare("UPDATE held_sign_ins SET expires_at='2000-01-01T00:00:00.000Z' WHERE email='late@example.test'").run();
  expect((await request("mobile/claim", cookie, late.proof)).status).toBe(401);
  expect(count("user_verified_emails")).toBe(0);

  const kept = await systemBrowserTicket("kept@example.test", { claim: true });
  expect((await request("mobile/claim", cookie, kept.proof)).status).toBe(200);
  // Spent: replayed from another unclaimed device, it attaches nothing.
  const elsewhere = await request("mobile/device", undefined, { secret: secret("s") });
  const replay = await request("mobile/claim", cookieOf(elsewhere), kept.proof);
  expect(replay.status).toBe(401);
  expect(await replay.json()).toMatchObject({ error: { code: "invalid_login_ticket" } });
});

it("spends a held sign-in only with its verifier, on an account still unclaimed, for an identity still new", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("l") });
  const cookie = cookieOf(device);
  const wrong = await systemBrowserTicket("wrong@example.test", { claim: true });
  const refused = await request("mobile/claim", cookie, { ...wrong.proof, codeVerifier: "x".repeat(43) });
  expect(refused.status).toBe(401);
  expect(await refused.json()).toMatchObject({ error: { code: "invalid_login_ticket" } });

  // Someone signed up with the address after it was held.
  const taken = await systemBrowserTicket("taken@example.test", { claim: true });
  await systemBrowserTicket("taken@example.test");
  const used = await request("mobile/claim", cookie, taken.proof);
  expect(used.status).toBe(409);
  expect(await used.json()).toMatchObject({ error: { code: "sign_in_already_used" } });

  const first = await systemBrowserTicket("first@example.test", { claim: true });
  const claimed = await request("mobile/claim", cookie, first.proof);
  expect(claimed.status).toBe(200);
  // Claimed: a later held sign-in is refused, and its ticket is not spent.
  const late = await systemBrowserTicket("second@example.test", { claim: true });
  const again = await request("mobile/claim", cookieOf(claimed), late.proof);
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ error: { code: "account_already_claimed" } });
  expect(db.prepare("SELECT consumed_at FROM held_sign_ins WHERE email='second@example.test'").get()).toEqual({ consumed_at: null });
});

it("makes no session from the secret once a claim has committed, even one that lands mid-restore", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("n") });
  const unclaimed = await device.json() as { user: { id: string } };
  // The person claims the account after the restore found it, before its session is written.
  const original = AuthService.prototype.createDeviceIdentitySession;
  const spy = vi.spyOn(AuthService.prototype, "createDeviceIdentitySession").mockImplementationOnce(async function (this: AuthService, userId, subject) {
    expect(await attachToUnclaimedAccount(sqliteD1(db), userId, "email", "claimer@example.test",
      { email: "claimer@example.test", name: "Claimer", avatarUrl: null })).not.toBeNull();
    return original.call(this, userId, subject);
  });
  try {
    const late = await request("mobile/device", undefined, { secret: secret("n") });
    expect(late.status).toBe(401);
    expect(await late.json()).toMatchObject({ error: { code: "device_sign_in_ended" } });
  } finally { spy.mockRestore(); }
  expect(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id=? AND revoked_at IS NULL").get(unclaimed.user.id)).toEqual({ n: 0 });
});

it("never moves an unclaimed account to itself, so a real sign-in can still claim it", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("m") });
  const unclaimed = await device.json() as { user: { id: string }; organization: { workspaceId: string } };
  const cookie = cookieOf(device);
  const workspaceId = unclaimed.organization.workspaceId;
  // Work in the Organization, so a move would have something to hand over.
  await objects.instances.get(workspaceId)!.canvasCreate({ workspaceId, canvasId: crypto.randomUUID(), title: "Plan",
    createdByUserId: unclaimed.user.id, authorityGeneration: 1 });
  const moving = () => db.prepare("SELECT unclaimed_moving_to FROM users WHERE id=?").get(unclaimed.user.id);
  const attempt = await appAttempt();

  // The cookie alone has no sign-in to hand over.
  const handoff = await request("mobile/handoff", cookie, { attemptId: attempt.attemptId, codeChallenge: attempt.codeChallenge });
  expect(handoff.status).toBe(403);
  expect(await handoff.json()).toMatchObject({ error: { code: "sign_in_required" } });
  // Nor does a ticket for the account itself claim or move it.
  const own = await new AuthService(bindings()).issueLoginTicket({ userId: unclaimed.user.id, audience: "browser",
    attemptId: attempt.attemptId, codeChallenge: attempt.codeChallenge });
  const self = await request("mobile/claim", cookie, { ...own, codeVerifier: attempt.codeVerifier });
  expect(self.status).toBe(403);
  expect(await self.json()).toMatchObject({ error: { code: "sign_in_required" } });
  expect(moving()).toEqual({ unclaimed_moving_to: null });
  await expect(new UnclaimedAccountService(bindings(), () => undefined).moveOrganization(unclaimed.user.id, unclaimed.user.id))
    .rejects.toMatchObject({ code: "unclaimed_account_self_move" });
  expect(moving()).toEqual({ unclaimed_moving_to: null });

  const person = await systemBrowserTicket("later@example.test", { claim: true });
  const claimed = await request("mobile/claim", cookie, person.proof);
  expect(claimed.status).toBe(200);
  expect(await claimed.json()).toMatchObject({ user: { id: unclaimed.user.id, email: "later@example.test" } });
});

it("refuses sharing, adding people, connecting and another Organization until the account is claimed", async () => {
  const device = await request("mobile/device", undefined, { secret: secret("i") });
  const { organization } = await device.json() as { organization: { workspaceId: string } };
  const cookie = cookieOf(device);
  expect((await request("workspace/select", cookie, { workspaceId: organization.workspaceId })).status).toBe(200);
  const { user } = await (await request("session", cookie)).json() as { user: { id: string } };
  const canvasId = crypto.randomUUID();
  await objects.instances.get(organization.workspaceId)!.canvasCreate({ workspaceId: organization.workspaceId, canvasId,
    title: "Plan", createdByUserId: user.id, authorityGeneration: 1 });
  const refusals = await Promise.all([
    // As the router reads it, this is /workspace/members.
    request(`api/${organization.workspaceId}/workspace/%6Dembers`, cookie, { email: "friend@example.test", role: "member" }),
    request(`api/${organization.workspaceId}/canvases/${canvasId}/audience`, cookie, { visibility: "creator", artifactVisibility: "public" }),
    request(`api/${organization.workspaceId}/sharing`, cookie, {}),
    request(`api/${organization.workspaceId}/workspace/members`, cookie, { email: "friend@example.test", role: "member" }),
    request(`api/${organization.workspaceId}/connections/google/start`, cookie, {}),
    request(`api/${organization.workspaceId}/connections/custom-mcp`, cookie, {}),
    request(`api/${organization.workspaceId}/connections/${crypto.randomUUID()}/installation/api-key`, cookie, { apiKey: "key" }),
    request("workspace/create", cookie, { name: "Second", operationId: crypto.randomUUID() }),
    request(`api/${organization.workspaceId}/workspace/billing/checkout`, cookie, { offerId: "plan", currency: "usd" }),
    request(`api/${organization.workspaceId}/workspace/billing/portal`, cookie, {}),
    request(`api/${organization.workspaceId}/workspace/billing/overages`, cookie, { enabled: true }),
    request("oauth/approve", cookie, { clientId: "client", redirectUri: "https://claude.ai/api/mcp/auth_callback",
      codeChallenge: "c".repeat(43), codeChallengeMethod: "S256", workspaceId: organization.workspaceId }),
  ]);
  for (const response of refusals) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "sign_in_required" } });
  }
  expect(count("workspaces")).toBe(1);
  // Reading the Organization is ordinary, and so is any sharing path that is not a new share.
  expect((await request(`api/${organization.workspaceId}/workspace/members`, cookie)).status).toBe(200);
  expect((await request(`api/${organization.workspaceId}/workspace/billing/credits`, cookie)).status).not.toBe(403);
  expect((await request(`api/${organization.workspaceId}/sharing/list`, cookie, {})).status).not.toBe(403);
});

it("sends nothing to a placeholder address", async () => {
  const send = vi.fn();
  const delivery = await sendEmail(createTestEnv({ APP_ENV: "production", EMAIL_FROM: "Rally <login@example.test>" }), {
    recipientEmail: "0198a000-0000-7000-8000-000000000001@rallywithai.internal", subject: "Hello", text: "Hello",
    idempotencyKey: "k", category: "notice", region: "global", sender: "transactional",
    errors: { unavailable: { code: "u", message: "u" }, failed: { code: "f", message: "f" } },
  }, send);
  expect(delivery).toBe("skipped");
  expect(send).not.toHaveBeenCalled();
});
