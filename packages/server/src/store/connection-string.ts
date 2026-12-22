/**
 * `sslrootcert=system` is libpq's name for the platform's trusted authorities;
 * node-postgres opens it as a file. Without it, node-postgres uses the
 * runtime's authorities. `verify-full` is what libpq requires with `system`,
 * and dropping the parameter alone could connect without TLS.
 */
export function nodePostgresUrl(connectionString: string): string {
  const query = connectionString.indexOf("?");
  if (query === -1) return connectionString;
  const params = new URLSearchParams(connectionString.slice(query + 1));
  if (params.getAll("sslrootcert").at(-1) !== "system") return connectionString;
  params.delete("sslrootcert");
  params.set("sslmode", "verify-full");
  return `${connectionString.slice(0, query)}?${params}`;
}
