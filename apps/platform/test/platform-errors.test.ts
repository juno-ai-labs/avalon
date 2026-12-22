import type { MockInstance } from "vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TestPlatform } from "./helpers";
import { startPlatform } from "./helpers";

// A failure the platform did not expect is logged by name and place, never by
// its message: a message can hold a value from a request or a row.

let platform: TestPlatform | null = null;
let error: MockInstance<typeof console.error>;
beforeEach(() => {
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await platform?.close();
  platform = null;
});

it("answers an unexpected failure with internal_error and logs its name, not its message", async () => {
  platform = await startPlatform({
    assets: () => {
      throw new TypeError("connection to postgres://ledger:hunter2@db failed");
    },
  });

  const response = await fetch(`${platform.base}/index.html`);

  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ error: { code: "internal_error" } });
  const lines = error.mock.calls.map((call) => String(call[0]));
  expect(lines.map((line) => JSON.parse(line) as unknown)).toMatchObject([{ event: "rally_unhandled_error", name: "TypeError" }]);
  expect(lines.join("\n")).not.toContain("hunter2");
});
