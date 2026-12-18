import { migratePostgres } from "../src/store/migrate";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL to the Postgres database to migrate.");
  process.exit(2);
}
const applied = await migratePostgres(url);
console.log(applied.length === 0 ? "Nothing to apply." : `Applied ${applied.join(", ")}.`);
