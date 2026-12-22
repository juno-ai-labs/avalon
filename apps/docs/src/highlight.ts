import { createHighlighter } from "shiki";
import type { ThemeRegistration } from "shiki";
import { escapeHtml } from "./html";

/** Code is on a dark panel in both themes, in the colours of the landing page's people and tools. */
const THEME: ThemeRegistration = {
  name: "rally",
  type: "dark",
  colors: { "editor.background": "#121316", "editor.foreground": "#dfe2e8" },
  tokenColors: [
    { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#868d9a" } },
    { scope: ["string", "punctuation.definition.string", "constant.other.symbol"], settings: { foreground: "#cdea7c" } },
    { scope: ["constant.numeric", "constant.language", "constant.character.escape"], settings: { foreground: "#ffd66b" } },
    { scope: ["keyword", "storage", "keyword.operator.new", "variable.language"], settings: { foreground: "#47c7fc" } },
    { scope: ["keyword.operator", "punctuation"], settings: { foreground: "#a9b0bd" } },
    { scope: ["entity.name.function", "support.function", "meta.function-call.generic"], settings: { foreground: "#ffb4d9" } },
    { scope: ["entity.name.type", "entity.name.class", "support.class", "support.type", "entity.name.namespace"], settings: { foreground: "#8fdcff" } },
    { scope: ["support.type.property-name", "variable.other.property", "meta.object-literal.key"], settings: { foreground: "#dfe2e8" } },
    { scope: ["variable.other.normal.shell", "punctuation.definition.variable.shell"], settings: { foreground: "#ffd66b" } },
  ],
};

const GRAMMARS = ["bash", "typescript", "python", "go", "rust", "ruby", "json", "toml", "http"];

export type Highlight = (code: string, grammar: string) => string;

export async function createHighlight(): Promise<Highlight> {
  const highlighter = await createHighlighter({ themes: [THEME], langs: GRAMMARS });
  return (code, grammar) => {
    if (grammar === "text") return `<pre class="code" tabindex="0"><code>${escapeHtml(code)}</code></pre>`;
    if (!GRAMMARS.includes(grammar)) throw new Error(`No grammar "${grammar}". Known: text, ${GRAMMARS.join(", ")}.`);
    return highlighter.codeToHtml(code, { lang: grammar, theme: "rally" }).replace(/<pre [^>]*>/u, '<pre class="code" tabindex="0">');
  };
}
