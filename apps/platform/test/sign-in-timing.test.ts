import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { TestPlatform } from "./helpers";
import { startPlatform } from "./helpers";

let platform: TestPlatform;

beforeAll(async () => {
  platform = await startPlatform();
});

afterAll(async () => {
  await platform.close();
});

describe("console sign-in", () => {
  it("hashes a password once for an unknown email, as for a wrong password, so timing does not reveal an account", async () => {
    const email = `timing-${randomUUID()}@example.test`;
    expect((await platform.call("/console/api/signup", { body: { email, password: "correct horse" } })).status).toBe(201);
    // PBKDF2 is the cost that differs: each hash is one `deriveBits`.
    const hashing = vi.spyOn(crypto.subtle, "deriveBits");
    try {
      const unknown = await platform.call("/console/api/login", { body: { email: `nobody-${randomUUID()}@example.test`, password: "correct horse" } });
      const forUnknown = hashing.mock.calls.length;
      hashing.mockClear();
      const wrong = await platform.call("/console/api/login", { body: { email, password: "wrong" } });
      expect([unknown.status, forUnknown, wrong.status, hashing.mock.calls.length]).toEqual([401, 1, 401, 1]);
    } finally {
      hashing.mockRestore();
    }
  });
});
