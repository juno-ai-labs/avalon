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
 * migrations write and nothing else.
 */
export default async function setup(project: TestProject): Promise<void> {
  const server = process.env.DATABASE_URL ?? (startPostgres() as string);
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  const name = "rally_test";
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(server);
  url.pathname = `/${name}`;
  await migratePostgres(url.toString());
  project.provide("databaseUrl", url.toString());
}
