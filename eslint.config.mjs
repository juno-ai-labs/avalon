import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/.claude/worktrees/**",
      "**/dist/**",
      "apps/console/public/docs/**",
      "**/.wrangler/**",
      "**/coverage/**",
      "**/node_modules/**",
      "**/.next/**",
      "sdks/rust/target/**",
      "sdks/python/.venv/**",
      "sdks/ruby/vendor/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  {
    files: ["**/*.{ts,mjs,js}"],
    languageOptions: { globals: { ...globals.node, ...globals.worker } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": "off",
    },
  },
  {
    files: ["apps/console/**/*.js", "apps/docs/assets/**/*.js"],
    languageOptions: { globals: { ...globals.browser } },
  },
);
