import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { migratedSqliteDatabase, sqliteD1 } from "./helpers/sqlite-d1";
import { databaseThroughMigration } from "./helpers/migrated-schema";
import { attachToUnclaimedAccount, isNewIdentity, persistVerifiedGoogleIdentity, persistVerifiedProviderIdentity, resolveVerifiedEmailIdentity } from "../src/services/login-identity-service";

const databases: DatabaseSync[] = [];
function database() {
  const db = migratedSqliteDatabase();
  databases.push(db);
  return db;
}
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
const google = { subject: "google-subject", email: "Person@Example.com", name: "Person", avatarUrl: null };

describe("verified login identities", () => {
  it("creates a normal email-only user without a fabricated Google subject and converges retries", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const [first, second] = await Promise.all([
      resolveVerifiedEmailIdentity(binding, "Guest@Example.com").then((user) => user.id),
      resolveVerifiedEmailIdentity(binding, "guest@example.com").then((user) => user.id),
    ]);
    expect(second).toBe(first);
    expect(db.prepare("SELECT id, platform_user_id, google_subject, onboarding_eligible FROM users").get())
      .toEqual({ id: first, platform_user_id: first, google_subject: null, onboarding_eligible: 0 });
    expect(db.prepare("SELECT user_id FROM user_verified_emails").all()).toEqual([{ user_id: first }]);
  });

  it("reuses a verified Google user's identity and preserves authored presentation", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const { id, created } = await persistVerifiedGoogleIdentity(binding, google);
    expect(created).toBe(true);
    db.prepare("UPDATE users SET presentation_json = ? WHERE id = ?").run('{"displayName":"Chosen name"}', id);
    expect(await resolveVerifiedEmailIdentity(binding, "PERSON@example.com")).toEqual({ id, created: false });
    expect(await persistVerifiedGoogleIdentity(binding, google)).toEqual({ id, created: false });
    expect(db.prepare("SELECT name FROM users WHERE id = ?").get(id)).toEqual({ name: "Chosen name" });
    expect(db.prepare("SELECT provider,user_id FROM user_login_identities ORDER BY provider").all())
      .toEqual([{ provider: "email", user_id: id }, { provider: "google", user_id: id }]);
  });

  it("removes old mailbox login bindings when a verified Google address changes", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const { id, created } = await persistVerifiedGoogleIdentity(binding, google);
    expect(created).toBe(true);
    await resolveVerifiedEmailIdentity(binding, google.email);
    expect(await persistVerifiedGoogleIdentity(binding, { ...google, email: "new@example.com" })).toEqual({ id, created: false });
    expect((await resolveVerifiedEmailIdentity(binding, "new@example.com")).id).toBe(id);
    const formerMailboxOwner = (await resolveVerifiedEmailIdentity(binding, google.email)).id;
    expect(formerMailboxOwner).not.toBe(id);
    expect(db.prepare("SELECT email FROM user_verified_emails WHERE user_id = ?").all(id)).toEqual([{ email: "new@example.com" }]);
  });

  it("refuses an unverified profile match but links a Google-verified mailbox to its email identity", async () => {
    const db = database();
    const binding = sqliteD1(db);
    db.prepare("INSERT INTO users (id,email,name,created_at,updated_at) VALUES ('unverified','raw@example.com','Raw','now','now')").run();
    await expect(resolveVerifiedEmailIdentity(binding, "raw@example.com")).rejects.toMatchObject({ code: "verified_identity_required" });
    const { id: guest, created } = await resolveVerifiedEmailIdentity(binding, google.email);
    expect(created).toBe(true);
    expect(await persistVerifiedGoogleIdentity(binding, google)).toEqual({ id: guest, created: false });
    expect((await resolveVerifiedEmailIdentity(binding, google.email)).id).toBe(guest);
    expect(db.prepare("SELECT user_id FROM user_login_identities WHERE provider = 'google'").all()).toEqual([{ user_id: guest }]);
    expect(db.prepare("SELECT platform_user_id FROM users WHERE id = ?").get(guest)).toEqual({ platform_user_id: guest });
  });

  it("links a Google sign-in to the account an Apple sign-in created with the same address", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const apple = await persistVerifiedProviderIdentity(binding, "apple", { subject: "apple-adam", email: "adam@example.com", name: "Adam", avatarUrl: null });
    expect(await persistVerifiedGoogleIdentity(binding, { subject: "google-adam", email: "Adam@Example.com", name: "Adam", avatarUrl: null }))
      .toEqual({ id: apple.id, created: false });
    expect(db.prepare("SELECT COUNT(*) AS users FROM users").get()).toEqual({ users: 1 });
    expect(db.prepare("SELECT provider, user_id FROM user_login_identities ORDER BY provider").all())
      .toEqual([{ provider: "apple", user_id: apple.id }, { provider: "google", user_id: apple.id }]);
  });

  it("keeps Apple connected, and the Google address primary, after the Google address changes", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const adam = await persistVerifiedGoogleIdentity(binding, { subject: "google-adam", email: "adam@example.com", name: "Adam", avatarUrl: null });
    const apple = { subject: "apple-adam", email: "adam@example.com", name: "Adam", avatarUrl: null };
    expect((await persistVerifiedProviderIdentity(binding, "apple", apple)).id).toBe(adam.id);
    await persistVerifiedGoogleIdentity(binding, { subject: "google-adam", email: "adam@email.com", name: "Adam", avatarUrl: null });
    // Apple still reports the old address; its own subject finds the account.
    expect(await persistVerifiedProviderIdentity(binding, "apple", apple)).toEqual({ id: adam.id, created: false });
    expect(db.prepare("SELECT email FROM users").all()).toEqual([{ email: "adam@email.com" }]);
    expect(db.prepare("SELECT email FROM user_verified_emails").all()).toEqual([{ email: "adam@email.com" }]);
  });

  it("refuses a Google address change to an address another account holds, and changes nothing", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const adam = await persistVerifiedGoogleIdentity(binding, { subject: "google-adam", email: "adam@example.com", name: "Adam", avatarUrl: null });
    const other = await resolveVerifiedEmailIdentity(binding, "adam@email.com");
    await expect(persistVerifiedGoogleIdentity(binding, { subject: "google-adam", email: "adam@email.com", name: "Adam", avatarUrl: null }))
      .rejects.toMatchObject({ code: "google_email_in_use", status: 409 });
    expect(db.prepare("SELECT id, email FROM users ORDER BY email").all())
      .toEqual([{ id: other.id, email: "adam@email.com" }, { id: adam.id, email: "adam@example.com" }]);
    expect(db.prepare("SELECT email, user_id FROM user_verified_emails ORDER BY email").all())
      .toEqual([{ email: "adam@email.com", user_id: other.id }, { email: "adam@example.com", user_id: adam.id }]);
  });

  it("does not call a failed first Google link a collision with the person's own account", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const own = await resolveVerifiedEmailIdentity(binding, "adam@example.com");
    // A transient D1 failure: the batch rolls back, so the account it would
    // have linked still has no Google subject when the failure is examined.
    const transient = new Error("D1_ERROR: network connection lost");
    const failing = new Proxy(binding, {
      get: (target, key) => key === "batch" ? () => Promise.reject(transient) : Reflect.get(target, key),
    });
    await expect(persistVerifiedGoogleIdentity(failing, { subject: "google-adam", email: "adam@example.com", name: "Adam", avatarUrl: null }))
      .rejects.toBe(transient);
    expect(db.prepare("SELECT id, google_subject FROM users").all()).toEqual([{ id: own.id, google_subject: null }]);
  });

  it("refuses a first Google sign-in whose address an account holds unverified", async () => {
    const db = database();
    db.prepare("INSERT INTO users (id,email,name,created_at,updated_at) VALUES ('unverified','raw@example.com','Raw','now','now')").run();
    await expect(persistVerifiedGoogleIdentity(sqliteD1(db), { subject: "google-raw", email: "raw@example.com", name: "Raw", avatarUrl: null }))
      .rejects.toMatchObject({ code: "google_email_in_use" });
    expect(db.prepare("SELECT id, google_subject FROM users").all()).toEqual([{ id: "unverified", google_subject: null }]);
  });

  it("refuses an Apple sign-in whose address belongs to an account that never verified it", async () => {
    const db = database();
    db.prepare("INSERT INTO users (id,email,name,created_at,updated_at) VALUES ('unverified','raw@example.com','Raw','now','now')").run();
    await expect(persistVerifiedProviderIdentity(sqliteD1(db), "apple", { subject: "apple-raw", email: "raw@example.com", name: "Raw", avatarUrl: null }))
      .rejects.toMatchObject({ code: "apple_email_in_use", status: 409 });
    expect(db.prepare("SELECT COUNT(*) AS identities FROM user_login_identities").get()).toEqual({ identities: 0 });
  });

  it("follows a changed Apple address on an Apple-only account, so the old mailbox can no longer sign in", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const apple = { subject: "apple-subject", email: "adam@example.com", name: "Adam", avatarUrl: null };
    const first = await persistVerifiedProviderIdentity(binding, "apple", apple);
    expect(first.created).toBe(true);
    expect((await resolveVerifiedEmailIdentity(binding, "adam@example.com")).id).toBe(first.id);
    expect(await persistVerifiedProviderIdentity(binding, "apple", { ...apple, email: "adam@email.com" })).toEqual({ id: first.id, created: false });
    expect(db.prepare("SELECT email FROM users WHERE id = ?").get(first.id)).toEqual({ email: "adam@email.com" });
    expect(db.prepare("SELECT email FROM user_verified_emails WHERE user_id = ?").all(first.id)).toEqual([{ email: "adam@email.com" }]);
    // Whoever holds the old mailbox next gets an account of their own, by email or by Google.
    expect((await resolveVerifiedEmailIdentity(binding, "adam@example.com")).id).not.toBe(first.id);
    expect((await resolveVerifiedEmailIdentity(binding, "adam@email.com")).id).toBe(first.id);
  });

  it("refuses an Apple address change to an address another account holds, and changes nothing", async () => {
    const db = database();
    const binding = sqliteD1(db);
    const apple = { subject: "apple-subject", email: "adam@example.com", name: "Adam", avatarUrl: null };
    const adam = await persistVerifiedProviderIdentity(binding, "apple", apple);
    const other = await resolveVerifiedEmailIdentity(binding, "adam@email.com");
    await expect(persistVerifiedProviderIdentity(binding, "apple", { ...apple, email: "adam@email.com" }))
      .rejects.toMatchObject({ code: "apple_email_in_use", status: 409 });
    expect(db.prepare("SELECT id, email FROM users ORDER BY email").all())
      .toEqual([{ id: other.id, email: "adam@email.com" }, { id: adam.id, email: "adam@example.com" }]);
  });

  it("upgrades populated identities with foreign keys on, preserving membership, sessions and routes", async () => {
    const db = databaseThroughMigration("0107_user_push_devices.sql");
    databases.push(db);
    db.exec(`INSERT INTO users (id,google_subject,email,name,platform_user_id,created_at,updated_at)
      VALUES ('u','subject','Mixed@Example.com','Name','u','now','now');
      INSERT INTO workspaces (id,name,slug,region,created_by_user_id,created_at,updated_at)
      VALUES ('w','Workspace','workspace','global','u','now','now');
      INSERT INTO workspace_members (workspace_id,user_id,role,status,joined_at) VALUES ('w','u','owner','active','now');
      INSERT INTO sessions (id,user_id,workspace_id,region,refresh_token_hash,expires_at,created_at)
      VALUES ('session','u','w','global','hash','later','now');
      INSERT INTO workstreams (id,workspace_id,do_identity_anchor) VALUES ('stream','w',1);
      INSERT INTO workstream_authority_routes
      (workspace_id,workstream_id,generation,object_name,state,source_fence_sequence,updated_at)
      VALUES ('w','stream',1,'stream-object','active',0,'now');`);
    // Seed every copied dependency branch with foreign keys enabled, including
    // grandchildren and SET NULL references that foreign_key_check cannot detect.
    db.exec(`
      INSERT INTO demo_operations (operation_id,company_name,presenter_user_id,pack_version,cast_json,workspace_id,status,attempt,created_at,updated_at)
      VALUES ('demo','Company','u','v1','{}','w','ready',1,'now','now');
      INSERT INTO demo_operation_phases (operation_id,phase,status,attempt,started_at,finished_at)
      VALUES ('demo','create','completed',1,'now','later');
      INSERT INTO telemetry_accepted_events (event_id,payload_hash,envelope_json,route,routing_basis,analytics_subject_id,subject_user_id,accepted_at,normalized_timestamp,delete_at,delivery_state)
      VALUES ('event','hash','{}','global','explicit_binding','person','u','now','now','later','pending');
      INSERT INTO workspace_invitations (id,workspace_id,email,invited_by_user_id,token_hash,expires_at,created_at,accepted_by_user_id)
      VALUES ('invite','w','invited@example.com','u','invite-hash','later','now','u');
      INSERT INTO telemetry_profile_jobs (id,subject_user_id,workspace_id,job_kind,destination_analytics_id,properties_json,version,state,created_at,delete_at)
      VALUES ('profile','u','w','group_profile','analytics-workspace','{}',1,'pending','now','later');
      INSERT INTO workstream_create_receipts (workspace_id,creator_user_id,client_message_id,workstream_id,generation,request_hash,state,created_at,updated_at)
      VALUES ('w','u','message','stream',1,'hash','completed','now','now');
      INSERT INTO demo_seed_receipts (operation_id,action_id,workspace_id,kind,room,workstream_id,substream_id,completed_at)
      VALUES ('demo','seed','w','create_workstream','room','stream','0','now');
      INSERT INTO oauth_states (id,region,provider,purpose,code_verifier_encrypted,user_id,workspace_id,return_uri,expires_at,invitation_id)
      VALUES ('oauth','global','google','login','encrypted','u','w','https://example.test','later','invite');
      INSERT INTO desktop_login_tickets (id,ticket_hash,user_id,workspace_id,region,expires_at,created_at)
      VALUES ('ticket','ticket-hash','u','w','global','later','now');
      INSERT INTO telemetry_crash_reports (crash_id,upload_id,subject_user_id,subject_workspace_id,installation_analytics_id,route,object_key,byte_size,content_sha256,release,build_id,platform,architecture,process_role,launch_id,channel,received_at,delete_at)
      VALUES ('crash','upload','u','w','installation','global','crash-object',1,'hash','release','build','darwin','arm64','main','launch','stable','now','later');
      INSERT INTO connector_ingress_routes (connection_id,workspace_id,region,connector_type,scope,status,updated_at)
      VALUES ('connection','w','global','slack','workspace','active','now');
      INSERT INTO user_push_devices (id,user_id,installation_id,platform,transport,topic,apns_environment,token,app_version,last_seen_at)
      VALUES ('device','u','installation','ios','apns','ai.rallywith.ios','production','token','1','now');
      INSERT INTO user_push_device_sessions (device_id,session_id) VALUES ('device','session');
      INSERT INTO push_delivery_receipts (workspace_id,intent_id,device_id,delivered_at) VALUES ('w','push','device','now');
      INSERT INTO audit_events (id,workspace_id,actor_type,actor_user_id,workstream_id,action,target_type,target_id,created_at)
      VALUES ('audit','w','user','u','stream','created','workstream','stream','now');
      INSERT INTO workspace_product_authority_routes (workspace_id,generation,state,updated_at)
      VALUES ('w',1,'active','now');
    `);
    const names = [
      "users", "demo_operations", "demo_operation_phases", "telemetry_accepted_events",
      "workspaces", "workspace_members", "workspace_invitations", "telemetry_profile_jobs",
      "workstream_create_receipts", "demo_seed_receipts", "oauth_states", "sessions",
      "desktop_login_tickets", "telemetry_crash_reports", "connector_ingress_routes",
      "user_push_devices", "user_push_device_sessions", "push_delivery_receipts", "workstreams",
      "audit_events", "workstream_authority_routes", "workspace_product_authority_routes",
    ];
    const rows = new Map(names.map((name) => [name, db.prepare(`SELECT * FROM ${name}`).all()]));
    for (const name of names) expect(rows.get(name), `${name} fixture must be populated`).toHaveLength(1);
    db.exec("BEGIN");
    db.exec(readFileSync(new URL("../../../packages/db/migrations/0108_email_login_identities.sql", import.meta.url), "utf8"));
    db.exec("COMMIT");
    for (const name of names) expect(db.prepare(`SELECT * FROM ${name}`).all(), `${name} must survive identity migration`).toEqual(rows.get(name));
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(() => db.exec("UPDATE users SET platform_user_id = 'another' WHERE id = 'u'"))
      .toThrow("platform_user_id_immutable");
    // This fixture stops at 0108; exercise its persisted identity output rather
    // than running the current service against a deliberately historical schema.
    expect(db.prepare("SELECT user_id FROM user_verified_emails WHERE email = ?").get("mixed@example.com"))
      .toEqual({ user_id: "u" });
  });

  describe("a held sign-in attached to an unclaimed account", () => {
    function unclaimedAccount(db: DatabaseSync) {
      const at = new Date().toISOString();
      db.prepare(`INSERT INTO users (id, email, name, created_at, updated_at, platform_user_id, unclaimed_at)
        VALUES ('unclaimed', 'unclaimed@rallywithai.internal', 'Rally user', ?, ?, 'unclaimed', ?)`).run(at, at, at);
      db.prepare("INSERT INTO user_login_identities (provider, subject, user_id, verified_at) VALUES ('device', 'secret', 'unclaimed', ?)").run(at);
    }
    const identities = (db: DatabaseSync) => db.prepare("SELECT provider, subject, user_id FROM user_login_identities ORDER BY provider").all();

    it("makes a first Google sign-in that account, and later Google sign-ins find it", async () => {
      const db = database();
      unclaimedAccount(db);
      const binding = sqliteD1(db);
      expect(await isNewIdentity(binding, "google", google.subject, google.email)).toBe(true);
      expect(await attachToUnclaimedAccount(binding, "unclaimed", "google", google.subject, google)).not.toBeNull();
      expect(db.prepare("SELECT id, email, name, google_subject, unclaimed_at FROM users").all())
        .toEqual([{ id: "unclaimed", email: "person@example.com", name: "Person", google_subject: "google-subject", unclaimed_at: null }]);
      expect(identities(db)).toEqual([{ provider: "google", subject: "google-subject", user_id: "unclaimed" }]);
      expect(db.prepare("SELECT email, user_id FROM user_verified_emails").all()).toEqual([{ email: "person@example.com", user_id: "unclaimed" }]);
      expect(await persistVerifiedGoogleIdentity(binding, google)).toEqual({ id: "unclaimed", created: false });
      expect(await isNewIdentity(binding, "google", google.subject, google.email)).toBe(false);
    });

    it("makes a first Apple sign-in that account", async () => {
      const db = database();
      unclaimedAccount(db);
      const apple = { subject: "apple-subject", email: "relay@privaterelay.appleid.com", name: "Apple Person", avatarUrl: null };
      expect(await attachToUnclaimedAccount(sqliteD1(db), "unclaimed", "apple", apple.subject, apple)).not.toBeNull();
      expect(identities(db)).toEqual([{ provider: "apple", subject: "apple-subject", user_id: "unclaimed" }]);
      expect(await persistVerifiedProviderIdentity(sqliteD1(db), "apple", apple)).toEqual({ id: "unclaimed", created: false });
    });

    it("attaches nothing that another account already holds, and leaves the unclaimed account as it was", async () => {
      const db = database();
      const binding = sqliteD1(db);
      await persistVerifiedGoogleIdentity(binding, google);
      unclaimedAccount(db);
      expect(await isNewIdentity(binding, "email", "person@example.com", "person@example.com")).toBe(false);
      expect(await attachToUnclaimedAccount(binding, "unclaimed", "google", google.subject, google)).toBeNull();
      expect(await attachToUnclaimedAccount(binding, "unclaimed", "email", "person@example.com",
        { email: "person@example.com", name: "person@example.com", avatarUrl: null })).toBeNull();
      expect(db.prepare("SELECT email, unclaimed_at IS NOT NULL AS unclaimed FROM users WHERE id = 'unclaimed'").get())
        .toEqual({ email: "unclaimed@rallywithai.internal", unclaimed: 1 });
      expect(db.prepare("SELECT provider FROM user_login_identities WHERE user_id = 'unclaimed'").all()).toEqual([{ provider: "device" }]);
    });

    it("attaches a second identity to nothing once the account is claimed or its work is moving", async () => {
      const db = database();
      const binding = sqliteD1(db);
      unclaimedAccount(db);
      expect(await attachToUnclaimedAccount(binding, "unclaimed", "google", google.subject, google)).not.toBeNull();
      // A second claim that raced the first: the account is no longer unclaimed.
      const apple = { subject: "apple-subject", email: "other@example.com", name: "Other", avatarUrl: null };
      expect(await attachToUnclaimedAccount(binding, "unclaimed", "apple", apple.subject, apple)).toBeNull();
      expect(db.prepare("SELECT email, google_subject FROM users WHERE id = 'unclaimed'").get())
        .toEqual({ email: "person@example.com", google_subject: "google-subject" });
      expect(identities(db)).toEqual([{ provider: "google", subject: "google-subject", user_id: "unclaimed" }]);

      const moving = database();
      unclaimedAccount(moving);
      moving.prepare("UPDATE users SET unclaimed_moving_to = 'someone' WHERE id = 'unclaimed'").run();
      expect(await attachToUnclaimedAccount(sqliteD1(moving), "unclaimed", "apple", apple.subject, apple)).toBeNull();
      expect(moving.prepare("SELECT email FROM users WHERE id = 'unclaimed'").get()).toEqual({ email: "unclaimed@rallywithai.internal" });
    });
  });
});
