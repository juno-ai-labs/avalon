import { asSubstreamId, asWorkspaceId, asWorkstreamId } from "@rally/contracts";
import { conversationObjectName } from "../src/durable-objects/names";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { terminalSandboxStableName } from "../src/services/terminal/coordinator";
import { advanceConversationTerminalSandbox } from "../src/services/terminal/lifecycle-alarm";
import { createTerminalFinalDiffPreserver } from "../src/services/terminal/lifecycle";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { HonoAppEnv } from "../src/env";
import type { TerminalProviderRpcBinding, TerminalProviderRpcSession } from "../src/services/terminal/provider-rpc-contract";
import { daytonaWebhookRoutes } from "../src/routes/daytona";
import { errorHandler } from "../src/middleware/errors";
import { createCloudflareTestBinding, createTestEnv } from "./helpers/cloudflare-test";
import { migratedSqliteDatabase, sqliteD1 } from "./helpers/sqlite-d1";
import { workspaceObjectSqliteDatabase } from "./helpers/workspace-object-tables";
import { seedWorkstreamObjectRoot, testSubstreamAgentsBinding, testTerminalPortFactory, testWorkstreamObjectStore } from "./helpers/durable-authority";
import { signedDaytonaHeaders } from "../scripts/daytona-webhook-provisioning";
import { refreshTerminalProviderObservation } from "../src/services/terminal/observation";

const W = "00000000-0000-4000-8000-000000000001";
const S = "00000000-0000-4000-8000-000000000002";
const U = "00000000-0000-4000-8000-000000000003";
const AT = "2026-09-14T00:00:00.000Z";
const secret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const databases: DatabaseSync[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
function fixture() {
  const database = migratedSqliteDatabase();
  const store = testWorkstreamObjectStore();
  databases.push(database, store);
  database.exec(`
    INSERT INTO users (id, google_subject, email, name, created_at, updated_at)
      VALUES ('${U}', 'webhook-user', 'webhook@example.com', 'Webhook', '${AT}', '${AT}');
    INSERT INTO workspaces (id, name, slug, region, created_by_user_id, created_at, updated_at)
      VALUES ('${W}', 'Webhook', 'webhook', 'global', '${U}', '${AT}', '${AT}');
    INSERT INTO workstreams (id, workspace_id, do_identity_anchor) VALUES ('${S}', '${W}', 1);
    UPDATE workstream_authority_control SET phase = 'maintenance_draining', generation = 1, updated_at = '${AT}' WHERE id = 1;
    UPDATE workstream_authority_control SET phase = 'maintenance_importing' WHERE id = 1;
    UPDATE workstream_authority_control SET phase = 'maintenance_verified' WHERE id = 1;
    UPDATE workstream_authority_control SET phase = 'durable_object_open', serving_contract_version = 1 WHERE id = 1;
  `);
  seedWorkstreamObjectRoot(store, { workspaceId: W, workstreamId: S });
  store.exec(`INSERT INTO terminal_workspace
    (id, provider, lifecycle_state, sandbox_id, generation, authority_fingerprint,
     applied_network_revision, version, created_at, updated_at, expire_due_at)
    VALUES (1, 'daytona', 'running', 'sandbox-1', 1, 'authority', 1, 1, 0, 0, 9999999999999)`);
  const snapshot = { id: "sandbox-1", name: "rally", state: "archived" as const, domainAllowList: [],
    labels: { "rally.workspace": W, "rally.workstream": S, "rally.generation": "1" } };
  // Only the external provider is a double; routing and authority execute real SQL.
  const getSandbox = vi.fn<TerminalProviderRpcSession["getSandbox"]>(async () => ({ ok: true, value: snapshot }));
  const unexpected = async (): Promise<never> => { throw new Error("Observation attempted a provider mutation"); };
  const binding: TerminalProviderRpcBinding = { createSession: async () => ({
    getSandbox, createSandbox: unexpected, prepareSandbox: unexpected, startSandbox: unexpected,
    recoverSandbox: unexpected, stopSandbox: unexpected, archiveSandbox: unexpected, deleteSandbox: unexpected,
    updateNetworkPolicy: unexpected, configureGitHubReadAccess: unexpected, clearGitHubReadAccess: unexpected,
    readFile: unexpected, openFile: unexpected, writeFile: unexpected, runUtilityCommand: unexpected, runCommand: unexpected,
    cleanupCommand: unexpected,
  }) };
  // The main conversation's object under the work stream's own id; a side
  // thread's is added under `<workstreamId>:<substreamId>` by the test that has one.
  const objectStores = new Map([[S, store]]);
  const env = createTestEnv({ DB: sqliteD1(database), AVALON_REGION: "global",
    SUBSTREAM_AGENTS: testSubstreamAgentsBinding(database, { objectStores }),
    DAYTONA_API_KEY: "test-key", DAYTONA_API_URL: "https://app.daytona.io/api", DAYTONA_TARGET: "us",
    DAYTONA_TERMINAL_SNAPSHOT: "snapshot", TERMINAL_REGION_CAPABILITY: "supported",
    DAYTONA_ORGANIZATION_ID: "org-1", DAYTONA_WEBHOOK_SECRET: secret, TERMINAL_PROVIDER: binding });
  const app = new Hono<HonoAppEnv>();
  app.onError(errorHandler);
  app.route("/ingest/daytona", daytonaWebhookRoutes);
  const terminal = testTerminalPortFactory(store)(W, S);
  const send = (payload: unknown, headers?: Record<string, string>) => {
    const body = JSON.stringify(payload);
    return app.request("https://api.example.com/ingest/daytona", { method: "POST", body,
      headers: headers ?? signedDaytonaHeaders(secret, body) }, env);
  };
  return { send, getSandbox, terminal, store, objectStores, env, snapshot };
}
const event = { event: "sandbox.state.updated", organizationId: "org-1", id: "sandbox-1", newState: "deleted" };
describe("Daytona webhook reconciliation", () => {
  it("reads current metadata for duplicate and out-of-order events without changing retention intent", async () => {
    const f = fixture();
    const before = await f.terminal.sandbox();
    for (let i = 0; i < 2; i += 1) expect((await f.send(event)).status).toBe(200);
    expect(await f.terminal.providerObservation()).toMatchObject({ state: "archived", errorCode: null });
    expect(await f.terminal.sandbox()).toEqual(before);
    expect(f.getSandbox).toHaveBeenCalledTimes(4);
  });
  it("rejects forged signatures and wrong organizations before provider lookup", async () => {
    const f = fixture();
    expect((await f.send(event, signedDaytonaHeaders(secret, "other body"))).status).toBe(401);
    expect((await f.send({ ...event, organizationId: "other-org" })).status).toBe(403);
    expect(f.getSandbox).not.toHaveBeenCalled();
  });
  it("ignores an old generation and another region", async () => {
    const f = fixture();
    f.store.exec("UPDATE terminal_workspace SET generation = 2, sandbox_id = 'replacement'");
    expect(await (await f.send(event)).json()).toEqual({ accepted: true, ignored: true });
    expect(await f.terminal.providerObservation()).toBeNull();
    f.env.AVALON_REGION = "eu";
    expect(await (await f.send(event)).json()).toEqual({ accepted: true, ignored: true });
  });
  it("a conversation's lifecycle pass leaves provider observation to its own entry and acts on nothing not due", async () => {
    const f = fixture();
    // Nothing is due on this row: the pass reports no wait and asks Daytona
    // nothing. Observation is the conversation's other entry.
    expect(await advanceConversationTerminalSandbox({ env: f.env, executionEnv: f.env, workspaceId: W,
      workstreamId: S, substreamId: "0", now: new Date(), failedAttempts: 0 })).toBeUndefined();
    expect(f.getSandbox).not.toHaveBeenCalled();
    expect(await f.terminal.providerObservation()).toBeNull();
  });

  it("a lifecycle pass lets a sandbox Daytona holds in transit fail, so the entry counts it, instead of answering a wait", async () => {
    const f = fixture();
    f.store.exec("UPDATE terminal_workspace SET lifecycle_state = 'stopped', archive_due_at = 1 WHERE id = 1");
    f.getSandbox.mockResolvedValue({ ok: true, value: { ...f.snapshot, state: "starting" } });
    await expect(advanceConversationTerminalSandbox({ env: f.env, executionEnv: f.env, workspaceId: W,
      workstreamId: S, substreamId: "0", now: new Date(), failedAttempts: 0 }))
      .rejects.toThrow("terminal_lifecycle_provider_transition_pending");
    expect(await f.terminal.sandbox()).toMatchObject({ lifecycleState: "stopped", archiveDueAt: 1, failureCode: null });
  });

  it("a conversation's lifecycle pass advances its own sandbox, whichever conversation of the Canvas it is", async () => {
    const f = fixture();
    const thread = "00000000-0000-4000-8000-000000000077";
    const threadStore = testWorkstreamObjectStore();
    databases.push(threadStore);
    seedWorkstreamObjectRoot(threadStore, { workspaceId: W, workstreamId: S });
    threadStore.exec(`INSERT INTO terminal_workspace
      (id, provider, lifecycle_state, stable_name, sandbox_id, generation, authority_fingerprint,
       applied_network_revision, version, created_at, updated_at, archive_due_at, expire_due_at)
      VALUES (1, 'daytona', 'stopped', '${await terminalSandboxStableName(W, S, thread)}', 'sandbox-2', 1, 'authority', 1, 1, 0, 0, 1, 9999999999999)`);
    f.objectStores.set(`${S}:${thread}`, threadStore);
    // Both conversations' archives are due, and Daytona has already archived
    // both, so each pass settles its own row without a provider mutation.
    f.store.exec("UPDATE terminal_workspace SET lifecycle_state = 'stopped', archive_due_at = 1 WHERE id = 1");
    f.getSandbox.mockImplementation(async (id) => ({ ok: true, value: { ...f.snapshot, id, labels: { ...f.snapshot.labels, ...(id === "sandbox-2" ? { "rally.substream": thread } : {}) } } }));

    for (const substreamId of ["0", thread]) {
      expect(await advanceConversationTerminalSandbox({ env: f.env, executionEnv: f.env, workspaceId: W,
        workstreamId: S, substreamId, now: new Date(), failedAttempts: 0 })).toBeUndefined();
    }
    expect(await f.terminal.sandbox()).toMatchObject({ sandboxId: "sandbox-1", lifecycleState: "archived" });
    expect(await testTerminalPortFactory(threadStore)(W, S, thread).sandbox())
      .toMatchObject({ sandboxId: "sandbox-2", lifecycleState: "archived" });
  });

  it("a final diff capture that fails says so rather than returning as if there were nothing to save", async () => {
    const f = fixture();
    const capture = (exitCode: number) => createTerminalFinalDiffPreserver(f.env, {
      runUtilityCommand: async () => ({ exitCode, stdout: "", stderr: "fatal: not a git repository" }),
    }, W, S);
    await expect(capture(128)("sandbox-1", 1)).rejects.toThrow("terminal_final_diff_failed:exit_128");
    // A failed capture records nothing, so expiry takes the diff again.
    expect(await f.terminal.sandbox()).toMatchObject({ finalDiffResourceId: null, finalDiffCapturedAt: null });
  });

  it("after too many failed passes, falls back to the changed files and then lets expiry go ahead", async () => {
    const f = fixture();
    const commands: string[] = [];
    const lastResort = createTerminalFinalDiffPreserver(f.env, {
      runUtilityCommand: async (_sandboxId, command) => {
        commands.push(command.command);
        return { exitCode: 124, stdout: "", stderr: "timed out" };
      },
    }, W, S, "0", { lastResort: true });
    // Both the full diff and the changed-file list fail; the delete is let
    // through rather than kept for good.
    await expect(lastResort("sandbox-1", 1)).resolves.toBeUndefined();
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain("git diff --binary");
    expect(commands[1]).not.toContain("git diff --binary");
    expect(commands[1]).toContain("git diff --stat");
    expect(await f.terminal.sandbox()).toMatchObject({ finalDiffResourceId: null, finalDiffCapturedAt: null });
  });

  it.skipIf(process.platform !== "linux")("records a final diff taken with nothing to keep, run in real Git, so expiry need not restore for it", async () => {
    const gitEnv = {
      ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const root = mkdtempSync(join(tmpdir(), "rally-terminal-final-diff-"));
    try {
      const git = (cwd: string, ...args: string[]) => {
        const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
        if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
      };
      const workspaces = {
        noRepository: join(root, "plain"),
        noCommit: join(root, "unborn"),
        clean: join(root, "clean"),
      };
      for (const dir of Object.values(workspaces)) mkdirSync(dir);
      writeFileSync(join(workspaces.noRepository, "notes.txt"), "notes\n");
      git(workspaces.noCommit, "init", "-q", "-b", "main");
      writeFileSync(join(workspaces.noCommit, "draft.txt"), "draft\n");
      git(workspaces.clean, "init", "-q", "-b", "main");
      writeFileSync(join(workspaces.clean, "one.txt"), "one\n");
      git(workspaces.clean, "add", "one.txt");
      git(workspaces.clean, "commit", "-q", "-m", "one");

      for (const cwd of Object.values(workspaces)) {
        const f = fixture();
        const capture = createTerminalFinalDiffPreserver(f.env, {
          runUtilityCommand: async (_sandboxId, command) => {
            const result = spawnSync("bash", ["-c", command.command], { cwd, encoding: "utf8", env: gitEnv });
            return { exitCode: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
          },
        }, W, S);
        await expect(capture("sandbox-1", 1)).resolves.toBeUndefined();
        expect(await f.terminal.sandbox()).toMatchObject({ finalDiffResourceId: null, finalDiffCapturedAt: expect.any(Number) });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")("links a child conversation's final diff to that conversation, which records it", async () => {
    const gitEnv = {
      ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const root = mkdtempSync(join(tmpdir(), "rally-terminal-child-diff-"));
    try {
      const git = (...args: string[]) => {
        const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv });
        if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
      };
      git("init", "-q", "-b", "main");
      writeFileSync(join(root, "one.txt"), "one\n");
      git("add", "one.txt");
      git("commit", "-q", "-m", "one");
      writeFileSync(join(root, "one.txt"), "one, edited\n");

      const f = fixture();
      const thread = "00000000-0000-4000-8000-000000000078";
      const threadStore = testWorkstreamObjectStore();
      databases.push(threadStore);
      seedWorkstreamObjectRoot(threadStore, { workspaceId: W, workstreamId: S });
      threadStore.exec(`INSERT INTO terminal_workspace
        (id, provider, lifecycle_state, sandbox_id, generation, authority_fingerprint,
         applied_network_revision, version, created_at, updated_at, expire_due_at)
        VALUES (1, 'daytona', 'running', 'sandbox-2', 1, 'authority', 1, 1, 0, 0, 9999999999999)`);
      f.objectStores.set(`${S}:${thread}`, threadStore);

      // The diff's resource row is the Organization's; the link is the conversation's.
      const workspace = workspaceObjectSqliteDatabase(W);
      databases.push(workspace);
      const attached: { object: string; resourceId: string }[] = [];
      const agents = f.env.SUBSTREAM_AGENTS;
      const named = new Map<DurableObjectId, string>();
      const database = sqliteD1(workspace);
      const payloads = createCloudflareTestBinding<R2Bucket>({ put: vi.fn(async () => undefined) });
      const substreamAgents = createCloudflareTestBinding<DurableObjectNamespace>({
        idFromName: (name: string) => { const id = agents.idFromName(name); named.set(id, name); return id; },
        get: (id: DurableObjectId) => new Proxy(agents.get(id), {
          get(target, property, receiver) {
            if (property !== "attachRuntimeResource") return Reflect.get(target, property, receiver) as unknown;
            return async (input: { resourceId: string }) => {
              attached.push({ object: named.get(id) ?? "unnamed", resourceId: input.resourceId });
              return { status: 200, bodyJson: "{}" };
            };
          },
        }),
      });
      const env = new Proxy(f.env, {
        get(target, property, receiver) {
          if (property === "DB") return database;
          if (property === "PAYLOADS") return payloads;
          if (property === "SUBSTREAM_AGENTS") return substreamAgents;
          return Reflect.get(target, property, receiver) as unknown;
        },
      });
      await createTerminalFinalDiffPreserver(env, {
        runUtilityCommand: async (_sandboxId, command) => {
          const result = spawnSync("bash", ["-c", command.command], { cwd: root, encoding: "utf8", env: gitEnv });
          return { exitCode: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
        },
      }, W, S, thread)("sandbox-2", 1);

      const recorded = await testTerminalPortFactory(threadStore)(W, S, thread).sandbox();
      expect(recorded).toMatchObject({ finalDiffResourceId: expect.any(String), finalDiffCapturedAt: expect.any(Number) });
      // The double serves every conversation from one stub, so what proves the
      // link's destination is the object name the attach was addressed to.
      expect(attached).toEqual([{
        object: conversationObjectName("global", asWorkspaceId(W), asWorkstreamId(S), asSubstreamId(thread)),
        resourceId: recorded!.finalDiffResourceId,
      }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the last observation on provider failure and can observe deletion without a webhook", async () => {
    const f = fixture();
    const identity = { sandboxId: "sandbox-1", generation: 1 };
    await refreshTerminalProviderObservation(f.terminal, { getSandbox: async () => f.snapshot }, identity);
    await expect(refreshTerminalProviderObservation(f.terminal, { getSandbox: async () => { throw new Error("offline"); } }, identity)).rejects.toThrow("offline");
    expect(await f.terminal.providerObservation()).toMatchObject({ state: "archived", errorCode: "provider_unavailable" });
    await refreshTerminalProviderObservation(f.terminal, { getSandbox: async () => { throw Object.assign(new Error("gone"), { status: 404 }); } }, identity);
    expect(await f.terminal.providerObservation()).toMatchObject({ state: "absent", errorCode: null });
    expect(await f.terminal.sandbox()).toMatchObject({ sandboxId: "sandbox-1", generation: 1 });
  });
});
