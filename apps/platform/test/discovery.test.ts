import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consoleFile } from "../src/console-files";
import type { TestPlatform } from "./helpers";
import { startPlatform } from "./helpers";

let platform: TestPlatform;

beforeAll(async () => {
  platform = await startPlatform({ assets: consoleFile });
});

afterAll(async () => {
  await platform.close();
});

const get = (path: string, accept?: string) => fetch(`${platform.base}${path}`, accept ? { headers: { accept } } : {});

describe("what the site tells agents", () => {
  it("serves the homepage as HTML to a browser and as markdown to an agent that asks, with the discovery links either way", async () => {
    const browser = await get("/", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
    const agent = await get("/", "text/markdown, text/html;q=0.9");
    const curl = await get("/", "*/*");
    const head = await fetch(`${platform.base}/`, { method: "HEAD" });
    for (const response of [browser, agent, curl, head]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("link")).toContain('</.well-known/api-catalog>; rel="api-catalog"');
      expect(response.headers.get("vary")).toContain("accept");
    }
    expect([browser.headers.get("content-type"), (await browser.text()).startsWith("<!doctype html>")]).toEqual(["text/html", true]);
    expect([agent.headers.get("content-type"), (await agent.text()).startsWith("# Rally\n")]).toEqual(["text/markdown; charset=utf-8", true]);
    expect(curl.headers.get("content-type")).toBe("text/html");
  });

  it("serves a page at its address with no extension, and answers 404 for one that is not there", async () => {
    const page = await get("/terms");
    expect([page.status, page.headers.get("content-type"), (await page.text()).startsWith("<!doctype html>")]).toEqual([200, "text/html", true]);
    expect((await get("/no-such-page")).status).toBe(404);
  });

  it("serves the console's page at each settings address", async () => {
    const home = await (await get("/")).text();
    for (const path of ["/settings/activity", "/settings/credits?purchase=done", "/settings"]) {
      const page = await get(path, "text/html");
      expect([page.status, page.headers.get("content-type"), (await page.text()) === home]).toEqual([200, "text/html", true]);
    }
    expect((await get("/settingsx")).status).toBe(404);
  });

  it("lists its Agent Skills with the digest of each file as served", async () => {
    const index = (await (await get("/.well-known/agent-skills/index.json")).json()) as {
      skills: { name: string; type: string; url: string; digest: string; description: string }[];
    };
    expect(index.skills.map(({ name, type, url }) => ({ name, type, url }))).toEqual([
      { name: "rally-api", type: "skill-md", url: "/agent-skills/rally-api/SKILL.md" },
    ]);
    const file = Buffer.from(await (await get(index.skills[0]!.url)).arrayBuffer());
    expect(index.skills[0]!.digest).toBe(`sha256:${createHash("sha256").update(file).digest("hex")}`);
    expect(index.skills[0]!.description.length).toBeGreaterThan(0);
  });

  it("serves the server's API catalog and OpenAPI document on the platform's host", async () => {
    const catalog = await get("/.well-known/api-catalog");
    const openapi = await get("/openapi.json");
    expect([catalog.status, openapi.status]).toEqual([200, 200]);
    expect(((await openapi.json()) as { servers: { url: string }[] }).servers).toEqual([{ url: platform.base }]);
  });
});
