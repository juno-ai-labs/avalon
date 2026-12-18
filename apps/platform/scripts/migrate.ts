import { fileURLToPath } from "node:url";
import { migratePostgres } from "@rally/server/migrate";

/** The session store's migrations, then the platform's, into one database. */
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL to the Postgres database to migrate.");
  process.exit(2);
}
const applied = [
  ...(await migratePostgres(url)),
  ...(await migratePostgres(url, { directory: fileURLToPath(new URL("../migrations/", import.meta.url)), namespace: "platform" })),
];
console.log(applied.length === 0 ? "Nothing to apply." : `Applied ${applied.join(", ")}.`);
