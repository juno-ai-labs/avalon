import { afterEach, describe, expect, it } from "vitest";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0).reverse()) await thing.stop();
});

describe("API discovery", () => {
  it("serves the API's OpenAPI document without a key, naming this server as its address", async () => {
    const upstream = await new FakeUpstream().start();
    const rally = await startRally({ upstream });
    running.push({ stop: () => upstream.stop() }, { stop: () => rally.close() });

    const response = await fetch(`${rally.url}/openapi.json`);
    const document = (await response.json()) as { openapi: string; servers: { url: string }[]; paths: Record<string, unknown> };
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "application/json"]);
    expect([document.openapi, document.servers]).toEqual(["3.1.0", [{ url: rally.url }]]);
    expect(Object.keys(document.paths)).toContain("/v1/responses");
  });

  it("lists the API in its catalog with links to its OpenAPI document and health check, and answers HEAD with the Link header", async () => {
    const upstream = await new FakeUpstream().start();
    const rally = await startRally({ upstream });
    running.push({ stop: () => upstream.stop() }, { stop: () => rally.close() });

    const response = await fetch(`${rally.url}/.well-known/api-catalog`);
    expect([response.status, response.headers.get("content-type")]).toEqual([200, 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"']);
    const catalog = (await response.json()) as { linkset: Record<string, unknown>[] };
    expect(catalog.linkset).toMatchObject([
      {
        anchor: `${rally.url}/v1`,
        "service-desc": [{ href: `${rally.url}/openapi.json` }],
        status: [{ href: `${rally.url}/health` }],
      },
    ]);
    const description = await fetch(String((catalog.linkset[0]!["service-desc"] as { href: string }[])[0]!.href));
    expect(description.status).toBe(200);

    const head = await fetch(`${rally.url}/.well-known/api-catalog`, { method: "HEAD" });
    expect([head.status, head.headers.get("link")]).toEqual([200, '</.well-known/api-catalog>; rel="api-catalog"']);
  });
});
