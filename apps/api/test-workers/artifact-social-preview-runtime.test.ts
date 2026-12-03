/// <reference types="@cloudflare/vitest-pool-workers/types" />

import { describe, expect, it } from "vitest";

import { injectSocialPreviewResponse } from "../src/artifacts/social-preview";

describe("artifact social preview HTML rewriting in workerd", () => {
  it("replaces authored tags Rally also emits and keeps the rest", async () => {
    const response = injectSocialPreviewResponse(new Response(
      "<!doctype html><html><head><title>Page</title>"
      + "<meta property=\"og:image\" content=\"social-preview.png\">"
      + "<meta property=\"OG:Image:Width\" content=\"10\">"
      + "<meta name=\"twitter:card\" content=\"summary\">"
      + "<link rel=\"canonical\" href=\"/elsewhere\">"
      + "<meta property=\"og:locale\" content=\"en_US\">"
      + "</head><body>Body</body></html>",
      { headers: { "content-type": "text/html; charset=utf-8" } },
    ), `<meta property="og:image" content="https://site.test/social-preview.png?v=2">`);

    const body = await response.text();
    expect(body).toBe(
      "<!doctype html><html><head><title>Page</title>"
      + "<meta property=\"og:locale\" content=\"en_US\">"
      + "\n<meta property=\"og:image\" content=\"https://site.test/social-preview.png?v=2\"></head><body>Body</body></html>",
    );
  });

  it("injects before an authored tag it removes from a head-less page", async () => {
    const response = injectSocialPreviewResponse(new Response(
      "<!doctype html><meta property=\"og:title\" content=\"Authored\"><p>Body</p>",
      { headers: { "content-type": "text/html" } },
    ), `<meta property="og:title" content="Preview">`);

    expect(await response.text()).toBe(
      "<!doctype html><head>\n<meta property=\"og:title\" content=\"Preview\">\n</head><p>Body</p>",
    );
  });

  it("fills a tag-omitting fragment and accepts mixed-case HTML media types", async () => {
    const response = injectSocialPreviewResponse(new Response(
      "<!doctype html><title>Authored</title><p>Body</p>",
      { headers: { "content-type": "Text/HTML; charset=utf-8" } },
    ), `<meta property="og:title" content="Fallback">`);

    const body = await response.text();
    expect(body.startsWith("<!doctype html>")).toBe(true);
    expect(body).toContain(`<head>\n<meta property="og:title" content="Fallback">\n</head>`);
    expect(body.indexOf("Fallback")).toBeLessThan(body.indexOf("<title>"));
  });

  it("fills an implied HTML head without buffering the response", async () => {
    const response = injectSocialPreviewResponse(new Response(
      "<!doctype html><html><body>Body</body></html>",
      { headers: { "content-type": "text/html; charset=utf-8" } },
    ), `<meta property="og:title" content="Preview title">`);

    const body = await response.text();
    expect(body).toContain(`<meta property="og:title" content="Preview title">`);
    expect(body.indexOf("og:title")).toBeLessThan(body.indexOf("<body>"));
  });

  it("leaves protected errors and JSON APIs byte-for-byte alone", async () => {
    const protectedResponse = injectSocialPreviewResponse(
      new Response("Open this site from Rally.", {
        status: 401,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
      `<meta property="og:title" content="Must not appear">`,
    );
    const jsonResponse = injectSocialPreviewResponse(
      Response.json({ ok: true }),
      `<meta property="og:title" content="Must not appear">`,
    );

    expect(await protectedResponse.text()).toBe("Open this site from Rally.");
    expect(await jsonResponse.json()).toEqual({ ok: true });
  });
});
