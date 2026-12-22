import { afterEach, describe, expect, it, vi } from "vitest";
import { staticKeys } from "../src/server";
import { API_KEY, startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

/**
 * Work a request repeats that depends only on the deployment, not the request:
 * a credential key import, the configured keys' hashes. And work it must not
 * do: read the body of a request it refuses.
 */

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const thing of running.splice(0)) await thing.stop();
});

async function setUp(config: Parameters<typeof startRally>[0]["config"] = {}) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, config });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  return rally;
}

function mcp(label: string, token: string): Record<string, unknown> {
  return { type: "mcp", server_label: label, server_url: `https://${label}.example.test/mcp`, authorization: token };
}

describe("per-request work", () => {
  it("imports the credential key once for every token it seals", async () => {
    // A key no other test in this file uses, so no earlier import is counted.
    const credentialKey = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8";
    const rally = await setUp({ credentialKey: () => credentialKey });
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    for (const name of ["first", "second"]) {
      const created = await rally.json("/v1/sessions", {
        body: {
          agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: [mcp(`${name}-shared`, "token-a")] },
          participants: [{ id: "maya", name: "Maya", tools: [mcp(`${name}-maya`, "token-b")] }],
        },
      });
      expect(created.status).toBe(200);
    }
    // Four tokens sealed, one import.
    expect(importKey.mock.calls.filter((call) => call[2] === "AES-GCM")).toHaveLength(1);
  });

  it("hashes the configured keys once, and afresh when the configured value changes", async () => {
    let configured = `rk_other_one, rk_other_two, ${API_KEY}`;
    const rally = await setUp({ authenticate: staticKeys(() => configured) });
    const digest = vi.spyOn(crypto.subtle, "digest");
    for (let request = 0; request < 3; request += 1) {
      expect((await rally.request("/v1/sessions/sess_missing")).status).toBe(404);
    }
    // Three configured keys hashed once, and the presented key on each of three requests.
    expect(digest).toHaveBeenCalledTimes(6);

    configured = "rk_rotated";
    expect((await rally.request("/v1/sessions/sess_missing")).status).toBe(401);
    expect((await rally.request("/v1/sessions/sess_missing", { key: "rk_rotated" })).status).toBe(404);
  });

  it("never reads the body of a request it refuses", async () => {
    const seen: Request[] = [];
    const keys = staticKeys(() => API_KEY);
    const rally = await setUp({
      authenticate(request, env) {
        seen.push(request);
        return keys(request, env);
      },
    });
    const refused = await rally.json<{ error: { code: string } }>("/v1/sessions", {
      body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" } },
      key: "rk_wrong",
    });
    expect(refused).toEqual({ status: 401, body: { error: expect.objectContaining({ code: "invalid_api_key" }) } });
    expect(seen.map((request) => request.bodyUsed)).toEqual([false]);
  });
});
