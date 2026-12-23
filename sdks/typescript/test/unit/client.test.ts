import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Rally, RallyError } from "../../src/index";
import { buildURL, retryAfterMs, route } from "../../src/core";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("configuring a client", () => {
  it("fails without a base URL, naming the option and the environment variable", () => {
    vi.stubEnv("RALLY_BASE_URL", "");
    let thrown: unknown;
    try {
      new Rally({ apiKey: "rk_test" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      name: "RallyError",
      message: "No Rally base URL. Pass `baseURL` to `new Rally()`, or set the RALLY_BASE_URL environment variable.",
    });
  });

  it("fails at construction on a base URL that is not an absolute http or https URL", () => {
    for (const baseURL of ["rally.example.com", "ftp://rally.example.com", "file:///srv/rally", "/v1"]) {
      expect(() => new Rally({ apiKey: "rk_test", baseURL })).toThrow(
        new RallyError("The Rally base URL must be an absolute http or https URL, such as https://rally.example.com."),
      );
    }
    expect(new Rally({ apiKey: "rk_test", baseURL: "https://rally.example.com/prefix" }).baseURL).toBe("https://rally.example.com/prefix");
  });

  it("fails without an API key, naming the option and the environment variable", () => {
    vi.stubEnv("RALLY_API_KEY", "");
    expect(() => new Rally({ baseURL: "http://rally.test" })).toThrow(
      new RallyError("No Rally API key. Pass `apiKey` to `new Rally()`, or set the RALLY_API_KEY environment variable."),
    );
  });

  it("reads the key and base URL from the environment and sends the key as a bearer token", async () => {
    vi.stubEnv("RALLY_API_KEY", "rk_from_env");
    vi.stubEnv("RALLY_BASE_URL", "http://env.rally.test/");
    const seen: { url: string; authorization: string | null }[] = [];
    const rally = new Rally({
      fetch: async (input, init) => {
        seen.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
        return Response.json({ id: "sess_1", object: "session.deleted", deleted: true });
      },
    });

    await rally.sessions.delete("sess_1");
    expect(rally.baseURL).toBe("http://env.rally.test/");
    expect(seen).toEqual([{ url: "http://env.rally.test/v1/sessions/sess_1", authorization: "Bearer rk_from_env" }]);
  });

  it("never shows the API key when the client is inspected, printed or serialized", () => {
    const rally = new Rally({ apiKey: "rk_secret_value_test", baseURL: "http://rally.test" });

    expect(inspect(rally, { depth: 10, showHidden: true })).not.toContain("rk_secret_value_test");
    expect(JSON.stringify(rally)).not.toContain("rk_secret_value_test");
    expect(String(Object.entries(rally))).not.toContain("rk_secret_value_test");
  });
});

describe("building a URL", () => {
  it("keeps a base path prefix, drops trailing slashes, and leaves out unset query values", () => {
    expect(buildURL("https://example.test/rally//", "/v1/sessions/s/events", { after: 4, limit: undefined })).toBe(
      "https://example.test/rally/v1/sessions/s/events?after=4",
    );
  });

  it("writes zero as a query value", () => {
    expect(buildURL("http://rally.test", "/v1/x", { after: 0, limit: 10 })).toBe("http://rally.test/v1/x?after=0&limit=10");
  });

  it("encodes each id as one path segment", () => {
    expect(route`/v1/sessions/${"a/b"}/participants/${"p ?#1"}`).toBe("/v1/sessions/a%2Fb/participants/p%20%3F%231");
  });
});

describe("reading Retry-After", () => {
  it("reads seconds, an HTTP date, and nothing", () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    expect(retryAfterMs(new Headers({ "retry-after": "2" }), now)).toBe(2000);
    expect(retryAfterMs(new Headers({ "retry-after": "Thu, 17 Dec 2026 10:00:03 GMT" }), now)).toBe(3000);
    expect(retryAfterMs(new Headers({ "retry-after": "soon" }), now)).toBe(null);
    expect(retryAfterMs(new Headers({ "retry-after": "" }), now)).toBe(null);
    expect(retryAfterMs(new Headers(), now)).toBe(null);
  });
});
