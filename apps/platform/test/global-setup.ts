import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";
import { migratePostgres } from "@rally/server/migrate";
import { createTestDatabase } from "../../../packages/server/test/global-setup";

/** A fresh database with the store's migrations and then the platform's. */
export default async function setup(project: TestProject): Promise<void> {
  const url = await createTestDatabase(async (databaseUrl) => {
    await migratePostgres(databaseUrl);
    await migratePostgres(databaseUrl, { directory: fileURLToPath(new URL("../migrations/", import.meta.url)), namespace: "platform" });
  });
  project.provide("databaseUrl", url);
}
