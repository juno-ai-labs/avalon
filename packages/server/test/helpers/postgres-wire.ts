import pg from "pg";
import { vi } from "vitest";

/**
 * Counts what this process sends to Postgres: each statement's first word
 * (BEGIN and COMMIT included), each connection opened and each one ended.
 * A round trip is what costs a request time, so latency tests count these
 * rather than which store method sent them. `restore` puts pg back.
 */
export function watchPostgres(): { statements: string[]; connects: () => number; ends: () => number; reset(): void; restore(): void } {
  const statements: string[] = [];
  let connects = 0;
  let ends = 0;
  const query = pg.Client.prototype.query;
  const connect = pg.Client.prototype.connect;
  const end = pg.Client.prototype.end;
  const querySpy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string } | undefined)?.text ?? "";
    statements.push(text.trim().split(/\s+/u)[0] ?? "");
    return (query as (...a: unknown[]) => unknown).apply(this, args) as never;
  });
  const connectSpy = vi.spyOn(pg.Client.prototype, "connect").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    connects += 1;
    return (connect as (...a: unknown[]) => unknown).apply(this, args) as never;
  });
  const endSpy = vi.spyOn(pg.Client.prototype, "end").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    ends += 1;
    return (end as (...a: unknown[]) => unknown).apply(this, args) as never;
  });
  return {
    statements,
    connects: () => connects,
    ends: () => ends,
    reset() {
      statements.length = 0;
      connects = 0;
      ends = 0;
    },
    restore() {
      querySpy.mockRestore();
      connectSpy.mockRestore();
      endSpy.mockRestore();
    },
  };
}
