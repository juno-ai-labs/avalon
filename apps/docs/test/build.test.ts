import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSite } from "../src/build";
import type { SearchEntry } from "../src/build";
import { Descriptions } from "../src/reference";
import type { OpenApi } from "../src/reference";
import { sampleRegion } from "../src/samples";
import { LANGUAGES } from "../src/site";

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

describe("the published site", () => {
  let files: Map<string, string>;

  beforeAll(async () => {
    files = await buildSite({
      content: at("content"),
      samples: at("samples"),
      assets: at("assets"),
      website: at("../console/public"),
      repository: at("../.."),
      openapi: JSON.parse(await readFile(at("../../packages/contracts/openapi.json"), "utf8")) as OpenApi,
    });
  });

  it("shows a sample in curl and every SDK", () => {
    const page = files.get("quickstart.html")!;
    expect([...page.matchAll(/data-lang="(\w+)"><pre/gu)].map((match) => match[1]).slice(0, 6)).toEqual(["curl", "typescript", "python", "go", "rust", "ruby"]);
  });

  it("documents an endpoint's fields from the OpenAPI document, nested ones included", () => {
    const page = files.get("api/put-participant.md")!;
    expect(page).toContain("`PUT /v1/sessions/{session_id}/participants/{participant_id}`");
    expect(page).toContain("- `name` (string, required): The name the agent and the others know them by.");
    expect(files.get("api/create-session.md")).toContain("  - `model` (string, required): Any [OpenRouter]");
  });

  it("exports a page as Markdown with its samples in full and its links absolute", () => {
    const page = files.get("quickstart.md")!;
    expect(page.startsWith("# Quickstart\n\n> Get a key,")).toBe(true);
    expect(page).toContain("Python:\n\n```python\nfrom rally import Rally\n");
    expect(page).toContain("](https://rallywith.ai/docs/function-calls)");
  });

  it("indexes each heading for search with the text under it", () => {
    const entries = JSON.parse(files.get("search.json")!) as SearchEntry[];
    const entry = entries.find(({ url }) => url === "/docs/self-hosting/docker#on-railway")!;
    expect([entry.page, entry.section, entry.heading]).toEqual(["Docker", "Deploy", "On Railway"]);
    expect(entry.text).toContain("Fork the repository, then create a Railway project");
    // The words around a sample are searched, not its code in six languages.
    expect(entries.find(({ url }) => url === "/docs/build-a-chat#1-open-a-room")!.text).toBe("When someone joins later, add them.");
  });
});

describe("a site with a mistake in it", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "rally-docs-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true });
  });

  const API: OpenApi = {
    paths: { "/v1/things": { post: { operationId: "createThing", requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } } } } } } as unknown as OpenApi["paths"],
    components: { schemas: { Thing: { type: "object", properties: { color: { type: "string" } }, required: ["color"] } } },
  };

  /** Builds a small site that is correct except for `overrides`. */
  async function build(name: string, overrides: Record<string, string | null> = {}, fields: Record<string, string> = { color: "Its color." }, openapi = API) {
    const directory = join(root, name);
    const contents: Record<string, string | null> = {
      "content/index.md": "---\ntitle: Home\ndescription: Start.\nmirrors: README.md\n---\nSee [things](/docs/api#body-parameters).\n\n@sample hello\n",
      "content/api.md": "---\ntitle: Create a thing\ndescription: Make one.\noperation: createThing\n---\nText.\n",
      "content/self-hosting.md": "---\ntitle: Self-hosting\ndescription: Run it.\n---\nText.\n",
      "README.md": "# Read me\n",
      // What every page's footer links to.
      "terms.html": "", "privacy.html": "", "refunds.html": "", "llms.txt": "",
      ...Object.fromEntries(LANGUAGES.map(({ file }) => [`samples/${file("hello")}`, "hello\n"])),
      ...overrides,
    };
    for (const [path, text] of Object.entries(contents)) {
      if (text === null) continue;
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), text);
    }
    return buildSite({
      content: join(directory, "content"),
      samples: join(directory, "samples"),
      assets: directory,
      website: directory,
      repository: directory,
      openapi,
      tabs: [{ title: "Guides", sections: [{ title: "All", pages: ["index", "api", "self-hosting"] }] }],
      descriptions: new Descriptions(fields),
    });
  }

  it("builds when nothing is wrong", async () => {
    expect([...(await build("right")).keys()].sort()).toEqual(["api.html", "api.md", "index.html", "index.md", "search.json", "self-hosting.html", "self-hosting.md", "sitemap.xml"]);
  });

  it.each<[string, Record<string, string | null>, string]>([
    ["a link to a page that does not exist", { "content/api.md": "---\ntitle: T\ndescription: D\noperation: createThing\n---\n[x](/docs/gone)\n" }, "api.html links to /docs/gone, which does not exist."],
    ["a link to a heading that does not exist", { "content/api.md": "---\ntitle: T\ndescription: D\noperation: createThing\n---\n[x](/docs/#gone)\n" }, "api.html links to /docs/#gone, and that page has no such heading."],
    ["a page outside the navigation", { "content/lost.md": "---\ntitle: T\ndescription: D\n---\n" }, "content/lost.md is not in the navigation"],
    ["a mirrored file that is gone", { "README.md": null }, "content/index.md mirrors README.md, which does not exist."],
    ["a sample missing in one language", { "samples/python/hello.py": null }, "python/hello.py"],
    ["a sample region that is not in the file", { "samples/ruby/hello.rb": "# docs:start other\nx\n# docs:end\n" }, 'samples/ruby/hello.rb has no region "".'],
    ["an operation with no page", { "content/api.md": "---\ntitle: T\ndescription: D\n---\n## Body parameters\n" }, "The operation createThing has no page."],
  ])("fails on %s", async (name, overrides, message) => {
    await expect(build(name.replaceAll(" ", "-"), overrides)).rejects.toThrow(message);
  });

  it("fails on an API field with no description, and on a description with no field", async () => {
    await expect(build("undescribed", {}, {})).rejects.toThrow("The API field Thing.color has no description.");
    await expect(build("unused", {}, { color: "Its color.", weight: "Its weight." })).rejects.toThrow("src/fields.ts describes weight, which no operation has.");
  });
});

describe("a sample's region", () => {
  it("joins the parts of one name and drops their shared indentation", () => {
    const source = "setup()\n  // docs:start\n  a()\n    b()\n  // docs:end\nhidden()\n  // docs:start\n  c()\n  // docs:end\n// docs:start other\nd()\n// docs:end\n";
    expect(sampleRegion(source, "", "x")).toBe("a()\n  b()\n\nc()");
    expect(sampleRegion(source, "other", "x")).toBe("d()");
  });

  it("names a sample whose region is never closed", () => {
    expect(() => sampleRegion("# docs:start\na()\n# docs:end\n# docs:start\nb()", "", "samples/go/x.go")).toThrow("samples/go/x.go has a docs:start with no docs:end.");
    expect(() => sampleRegion("# docs:start\na()\n# docs:start\nb()\n# docs:end", "", "samples/go/x.go")).toThrow("samples/go/x.go starts a region before it ends the last one.");
  });
});
