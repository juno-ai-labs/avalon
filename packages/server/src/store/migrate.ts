import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { nodePostgresUrl } from "./connection-string";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations/", import.meta.url));

/**
 * Applies the Postgres store's SQL migrations that have not run yet, each in
 * its own transaction, under an advisory lock so two deploys do not race.
 * Node only: on Workers, run it from a deploy step.
 */
export async function migratePostgres(
  connectionString: string,
  options: { directory?: string; namespace?: string } = {},
): Promise<string[]> {
  const directory = options.directory ?? MIGRATIONS_DIR;
  const name = (file: string) => (options.namespace ? `${options.namespace}/${file}` : file);
  const client = new pg.Client({ connectionString: nodePostgresUrl(connectionString) });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('rally_migrations'))");
    await client.query("CREATE TABLE IF NOT EXISTS rally_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await client.query<{ name: string }>("SELECT name FROM rally_migrations")).rows.map((row) => row.name));
    const files = readdirSync(directory).filter((file) => file.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(name(file))) continue;
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(join(directory, file), "utf8"));
        await client.query("INSERT INTO rally_migrations (name) VALUES ($1)", [name(file)]);
        await client.query("COMMIT");
        applied.push(name(file));
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('rally_migrations'))").catch(() => undefined);
    await client.end();
  }
  return applied;
}
