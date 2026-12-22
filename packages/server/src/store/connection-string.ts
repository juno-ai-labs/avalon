/**
 * The connection string as node-postgres can read it. `sslrootcert=system` is
 * libpq's name for the platform's trusted certificate authorities, and
 * PlanetScale puts it in the URLs it hands out; node-postgres takes it for a
 * file called `system` and throws ENOENT. With no `sslrootcert` it checks the
 * server against the runtime's own trusted authorities, which is what was
 * asked for. libpq allows `system` only with `sslmode=verify-full` and
 * defaults to it, so the mode is set too: dropping the parameter alone could
 * leave the connection unencrypted.
 */
export function nodePostgresUrl(connectionString: string): string {
  const query = connectionString.indexOf("?");
  if (query === -1) return connectionString;
  const params = new URLSearchParams(connectionString.slice(query + 1));
  if (params.get("sslrootcert") !== "system") return connectionString;
  params.delete("sslrootcert");
  params.set("sslmode", "verify-full");
  return `${connectionString.slice(0, query)}?${params}`;
}
