import { execFileSync } from "node:child_process";
import { readPage } from "./markdown";
import { TABS } from "./site";

/**
 * Prints the site pages that carry over the given Markdown files, or, with
 * none given, the Markdown files this branch changed. Run it after changing
 * a document, and carry the change over to each page it prints.
 *
 *   pnpm docs:mirrors [docs/sdks.md ...]
 */
const root = new URL("../../../", import.meta.url).pathname;
const content = new URL("../content", import.meta.url).pathname;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);

const given = process.argv.slice(2);
const files = given.length > 0 ? given : [...git("diff", "--name-only", git("merge-base", "HEAD", "origin/main")[0]!, "--", "*.md"), ...git("ls-files", "--others", "--exclude-standard", "--", "*.md")];

const pages = await Promise.all(TABS.flatMap((tab) => tab.sections.flatMap((section) => section.pages)).map((slug) => readPage(content, slug)));
for (const file of files.filter((path) => !path.startsWith("apps/docs/"))) {
  const mirrored = pages.filter((page) => page.mirrors.includes(file)).map((page) => `apps/docs/content/${page.slug}.md`);
  console.log(`${file}: ${mirrored.length > 0 ? `check ${mirrored.join(", ")}` : "no page carries this file"}`);
}
