import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openDatabase } from "./helpers";

// Migration 0003 decides which sign-ins and keys to end. The test database had
// no rows when it ran, so this runs it again over rows as the deploy left them.

/** Within the ten minutes from the deploy that removed passwords. */
const CONFIRMED = Date.UTC(2026, 11, 22, 20, 34, 25);

let db: pg.Client;
beforeAll(async () => {
  db = await openDatabase();
});
afterAll(async () => {
  await db.end();
});

/** An account with a sign-in and a key made at each of `times`. */
async function account(createdAt: number, confirmedAt: number, times: number[]): Promise<string> {
  const id = `acct_${randomUUID()}`;
  await db.query(`INSERT INTO rally_accounts (id, email, created_at, email_verified_at) VALUES ($1, $2, $3, $4)`, [id, `${id}@example.test`, createdAt, confirmedAt]);
  for (const at of times) {
    await db.query(`INSERT INTO rally_console_tokens (token_hash, account_id, created_at) VALUES ($1, $2, $3)`, [randomUUID(), id, at]);
    await db.query(`INSERT INTO rally_api_keys (id, account_id, name, hint, key_hash, created_at) VALUES ($1, $2, 'k', 'abcd', $3, $4)`, [randomUUID(), id, randomUUID(), at]);
  }
  return id;
}

/** When the account's live sign-ins and keys were made, from its confirmation. */
async function live(id: string, confirmedAt: number): Promise<{ signIns: number[]; keys: number[] }> {
  const times = async (sql: string) => (await db.query<{ at: string }>(sql, [id])).rows.map((row) => Number(row.at) - confirmedAt);
  return {
    signIns: await times(`SELECT created_at AS at FROM rally_console_tokens WHERE account_id = $1 ORDER BY 1`),
    keys: await times(`SELECT created_at AS at FROM rally_api_keys WHERE account_id = $1 AND revoked_at IS NULL ORDER BY 1`),
  };
}

it("ends what the Worker with passwords wrote as an owner first signed in, and nothing else", async () => {
  const around = (confirmedAt: number) => [-10_001, -10_000, 0, 10_000, 10_001].map((offset) => confirmedAt + offset);
  const later = Date.UTC(2026, 11, 22, 21, 0, 0);
  const squatted = await account(CONFIRMED - 86_400_000, CONFIRMED, around(CONFIRMED));
  const signedUpByLink = await account(CONFIRMED, CONFIRMED, around(CONFIRMED));
  const confirmedLater = await account(CONFIRMED - 86_400_000, later, around(later));

  await db.query(await readFile(new URL("../migrations/0003_after_passwords.sql", import.meta.url), "utf8"));

  expect(await live(squatted, CONFIRMED)).toEqual({ signIns: [-10_001, 0, 10_001], keys: [-10_001, 10_001] });
  const all = [-10_001, -10_000, 0, 10_000, 10_001];
  expect(await live(signedUpByLink, CONFIRMED)).toEqual({ signIns: all, keys: all });
  expect(await live(confirmedLater, later)).toEqual({ signIns: all, keys: all });
});
