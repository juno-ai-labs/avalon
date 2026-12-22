import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts"] } },
      {
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.test.ts"],
          // One Rally test server for the whole run; each test makes its own sessions.
          globalSetup: ["./test/e2e/global-setup.ts"],
        },
      },
    ],
  },
});
