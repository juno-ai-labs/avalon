import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openDatabase } from "./helpers";

// Migration 0003 decides which sign-ins and keys to end. The test database had
// no rows when it ran, so this runs it again over rows as the deploy left them.

/** The ten minutes from the deploy that removed passwords. */
const FROM = Date.UTC(2026, 11, 22, 20, 34, 21);
const TO = Date.UTC(2026, 11, 22, 20, 44, 31);

let db: pg.Client;
beforeAll(async () => {
  db = await openDatabase();
});
afterAll(async () => {
  await db.end();
});

/** An account with a sign-in and a key made as its email was confirmed, and another of each an hour later. */
async function account(createdAt: number, confirmedAt: number): Promise<string> {
  const id = `acct_${randomUUID()}`;
  await db.query(`INSERT INTO rally_accounts (id, email, created_at, email_verified_at) VALUES ($1, $2, $3, $4)`, [id, `${id}@example.test`, createdAt, confirmedAt]);
  for (const at of [confirmedAt, confirmedAt + 3_600_000]) {
    await db.query(`INSERT INTO rally_console_tokens (token_hash, account_id, created_at) VALUES ($1, $2, $3)`, [randomUUID(), id, at]);
    await db.query(`INSERT INTO rally_api_keys (id, account_id, name, hint, key_hash, created_at) VALUES ($1, $2, 'k', 'abcd', $3, $4)`, [randomUUID(), id, randomUUID(), at]);
  }
  return id;
}

async function live(id: string): Promise<{ signIns: number; keys: number }> {
  const result = await db.query<{ signIns: number; keys: number }>(
    `SELECT (SELECT count(*)::int FROM rally_console_tokens WHERE account_id = $1) AS "signIns",
            (SELECT count(*)::int FROM rally_api_keys WHERE account_id = $1 AND revoked_at IS NULL) AS keys`,
    [id],
  );
  return result.rows[0]!;
}

it("ends every sign-in and key of a password account confirmed during the deploy, and no other account's", async () => {
  const older = FROM - 86_400_000;
  const ended = [await account(older, FROM), await account(older, TO), await account(FROM + 5, FROM)];
  const kept = [
    await account(older, FROM - 1), // confirmed before the deploy
    await account(older, TO + 1), // and after it
    await account(FROM, FROM), // made by link, so never anyone else's
  ];

  await db.query(await readFile(new URL("../migrations/0003_after_passwords.sql", import.meta.url), "utf8"));

  for (const id of ended) expect(await live(id)).toEqual({ signIns: 0, keys: 0 });
  for (const id of kept) expect(await live(id)).toEqual({ signIns: 2, keys: 2 });
});
