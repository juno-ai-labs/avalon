import { basename } from "node:path";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { migratePostgres } from "../src/store/migrate";
// @ts-expect-error The repository's own script is plain JavaScript.
import { startPostgres } from "../../../scripts/local-postgres.mjs";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/**
 * One real Postgres for the run: `DATABASE_URL` when set (CI's service
 * container), else a local cluster started by scripts/local-postgres.mjs. A
 * fresh database is created and migrated, so a run starts from the schema the
 * migrations write and nothing else. The database is named after the package
 * running the tests, because `pnpm test` runs packages at the same time and
 * one shared name would have each drop the other's database.
 */
export async function createTestDatabase(
  migrate: (url: string) => Promise<unknown> = migratePostgres,
): Promise<string> {
  const server = process.env.DATABASE_URL ?? (startPostgres() as string);
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  const name = `rally_test_${basename(process.cwd()).replace(/\W/g, "_")}`;
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(server);
  url.pathname = `/${name}`;
  await migrate(url.toString());
  return url.toString();
}

export default async function setup(project: TestProject): Promise<void> {
  project.provide("databaseUrl", await createTestDatabase());
}
