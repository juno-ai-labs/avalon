/**
 * A platform D1 database migrated through the checked-in chain, so fixtures
 * read the route table production has rather than an early version of it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const platformMigrationsDirectory = fileURLToPath(new URL("../../../../packages/db/platform-migrations/", import.meta.url));

/** Apply platform migrations in order, stopping after `through` when given. */
export function platformDatabase(through?: string): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  for (const fileName of readdirSync(platformMigrationsDirectory).filter((name) => name.endsWith(".sql")).sort()) {
    database.exec(readFileSync(`${platformMigrationsDirectory}/${fileName}`, "utf8"));
    if (fileName === through) break;
  }
  return database;
}
