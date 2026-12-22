import { expect, inject, it } from "vitest";
import { nodePostgresUrl } from "../src/store/connection-string";
import { migratePostgres } from "../src/store/migrate";
import { openPostgres, openRequestPostgres } from "../src/store/postgres";

// PlanetScale's URLs end in `sslrootcert=system`, which node-postgres reads as a file name.
// A client that insists on verified TLS is refused by the test Postgres, which serves none, and
// refuses a developer's own Postgres that serves it with a self-signed certificate.
const systemUrl = () => {
  const url = new URL(inject("databaseUrl"));
  url.searchParams.set("sslrootcert", "system");
  return url.toString();
};
const REFUSED = /does not support SSL connections|certificate/;

it("migrates over TLS when the URL trusts the system's authorities", async () => {
  await expect(migratePostgres(systemUrl())).rejects.toThrow(REFUSED);
});

it.each(["pool", "client"] as const)("opens a %s connection over TLS when the URL trusts the system's authorities", async (mode) => {
  await expect(openPostgres(systemUrl(), mode).run((query) => query("SELECT 1", []))).rejects.toThrow(REFUSED);
});

it("opens a request's connection over TLS when the URL trusts the system's authorities", async () => {
  const db = openRequestPostgres(systemUrl(), "client");
  await expect(db.run((query) => query("SELECT 1", []))).rejects.toThrow(REFUSED);
  await db.close();
});

it.each([
  ["postgres://u:p%40s@db.test/app?sslrootcert=system", "postgres://u:p%40s@db.test/app?sslmode=verify-full"],
  ["postgres://u:p@db.test/app?sslmode=require&sslrootcert=system&application_name=x", "postgres://u:p@db.test/app?sslmode=verify-full&application_name=x"],
  ["postgres://u:p@db.test/app?sslmode=verify-full&sslrootcert=/etc/ca.pem", "postgres://u:p@db.test/app?sslmode=verify-full&sslrootcert=/etc/ca.pem"],
  ["postgres://u:p@db.test/app?sslrootcert=system&sslrootcert=/etc/ca.pem", "postgres://u:p@db.test/app?sslrootcert=system&sslrootcert=/etc/ca.pem"],
  ["postgres://u:p@db.test/app", "postgres://u:p@db.test/app"],
])("reads %s as %s", (given, read) => {
  expect(nodePostgresUrl(given)).toBe(read);
});
