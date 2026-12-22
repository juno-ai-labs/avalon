/** The site's shape: which pages exist, in what order, under which tab. A page is `content/<slug>.md`. */

export interface Section {
  title: string;
  pages: string[];
}

export interface Tab {
  title: string;
  sections: Section[];
}

export const TABS: Tab[] = [
  {
    title: "Guides",
    sections: [
      { title: "Get started", pages: ["index", "quickstart", "concepts", "sdks"] },
      { title: "Conversations", pages: ["addressing", "streaming", "sessions", "compaction"] },
      { title: "Tools", pages: ["function-calls", "personal-tools", "code-mode"] },
      { title: "Build", pages: ["build-a-chat", "openai-sdk"] },
      { title: "Go live", pages: ["credits-and-costs", "production"] },
    ],
  },
  {
    title: "API reference",
    sections: [
      { title: "Basics", pages: ["api", "api/errors"] },
      { title: "Responses", pages: ["api/create-response", "api/compact-response"] },
      { title: "Sessions", pages: ["api/create-session", "api/get-session", "api/update-session", "api/delete-session"] },
      { title: "Participants", pages: ["api/put-participant", "api/remove-participant"] },
      { title: "Events", pages: ["api/post-events", "api/list-events"] },
      { title: "Objects", pages: ["api/tools", "api/items", "api/session-events"] },
    ],
  },
  {
    title: "Self-hosting",
    sections: [
      { title: "Self-hosting", pages: ["self-hosting", "self-hosting/configuration"] },
      { title: "Deploy", pages: ["self-hosting/docker", "self-hosting/node", "self-hosting/cloudflare"] },
      { title: "Operate", pages: ["self-hosting/customize", "self-hosting/operations"] },
    ],
  },
];

/** The languages every sample is written in, in tab order. */
export const LANGUAGES = [
  { id: "curl", label: "curl", grammar: "bash", file: (name: string) => `curl/${name}.sh` },
  { id: "typescript", label: "TypeScript", grammar: "typescript", file: (name: string) => `typescript/${name}.ts` },
  { id: "python", label: "Python", grammar: "python", file: (name: string) => `python/${name}.py` },
  { id: "go", label: "Go", grammar: "go", file: (name: string) => `go/${name}/main.go` },
  { id: "rust", label: "Rust", grammar: "rust", file: (name: string) => `rust/src/bin/${name}.rs` },
  { id: "ruby", label: "Ruby", grammar: "ruby", file: (name: string) => `ruby/${name}.rb` },
] as const;

/** Where a page is served: the index at `/docs/`, the rest with no extension. */
export function pageUrl(slug: string): string {
  return slug === "index" ? "/docs/" : `/docs/${slug}`;
}
