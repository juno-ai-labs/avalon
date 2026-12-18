import { migratePostgres } from "@rally/server/migrate";
import { postgresUrl } from "@rally/server/postgres";

// Applies the session store's migrations to DATABASE_URL. Safe to run on every
// start, and from several replicas at once: each migration is recorded once,
// under an advisory lock. The Docker image keeps the SQL files beside its
// bundle and names them with RALLY_MIGRATIONS_DIR.
const directory = process.env.RALLY_MIGRATIONS_DIR;
const applied = await migratePostgres(postgresUrl(process.env), directory ? { directory } : {});
console.log(JSON.stringify({ event: "rally_migrated", applied }));
