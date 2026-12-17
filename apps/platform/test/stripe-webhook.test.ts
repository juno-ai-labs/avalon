import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestPlatform } from "./helpers";
import { openDatabase, paidCheckout, startPlatform } from "./helpers";

let platform: TestPlatform;
let db: pg.Client;

beforeAll(async () => {
  platform = await startPlatform();
  db = await openDatabase();
});

afterAll(async () => {
  await db.end();
  await platform.close();
});

/** The ledger rows a Checkout session wrote, as `kind amount_micro`. */
async function ledgerFor(checkoutId: string): Promise<string[]> {
  const result = await db.query<{ kind: string; amount_micro: string }>(
    `SELECT kind, amount_micro FROM rally_credit_ledger WHERE reference = $1 ORDER BY id`,
    [checkoutId],
  );
  return result.rows.map((row) => `${row.kind} ${row.amount_micro}`);
}

async function balanceOf(token: string): Promise<number> {
  return (await platform.call("/console/api/account", { token })).body.balance_usd;
}

function withSession(event: ReturnType<typeof paidCheckout>, changes: Record<string, unknown>) {
  return { ...event, data: { object: { ...event.data.object, ...changes } } };
}

describe("the Stripe webhook", () => {
  it("credits nothing for a completed Checkout that is not paid yet", async () => {
    const ada = await platform.signUp("ada");
    const event = withSession(paidCheckout(await platform.accountIdOf(ada.token), "cs_unpaid", 10_000), { payment_status: "unpaid" });
    expect(await platform.deliver(event)).toEqual({ status: 200, body: { received: true, credited: false } });
    expect(await ledgerFor("cs_unpaid")).toEqual([]);
    expect(await balanceOf(ada.token)).toBe(0);
  });

  it("credits a delayed payment once when it succeeds, after the unpaid completion", async () => {
    const ada = await platform.signUp("ada");
    const accountId = await platform.accountIdOf(ada.token);
    const completed = withSession(paidCheckout(accountId, "cs_async", 10_000), { payment_status: "unpaid" });
    expect((await platform.deliver(completed)).body).toEqual({ received: true, credited: false });

    const succeeded = withSession({ ...paidCheckout(accountId, "cs_async", 10_000), type: "checkout.session.async_payment_succeeded" }, {});
    expect(await platform.deliver(succeeded)).toEqual({ status: 200, body: { received: true, credited: true } });
    expect(await platform.deliver(succeeded)).toEqual({ status: 200, body: { received: true, credited: false } });
    expect(await ledgerFor("cs_async")).toEqual(["purchase 100000000", "fee -8000000"]);
    expect(await balanceOf(ada.token)).toBe(92);
  });

  it("refuses a paid Checkout in a currency other than US dollars, crediting nothing", async () => {
    const ada = await platform.signUp("ada");
    const event = withSession(paidCheckout(await platform.accountIdOf(ada.token), "cs_eur", 10_000), { currency: "eur" });
    const delivered = await platform.deliver(event);
    expect(delivered.status).toBe(400);
    expect(delivered.body.error.code).toBe("currency_not_usd");
    expect(await ledgerFor("cs_eur")).toEqual([]);
    expect(await balanceOf(ada.token)).toBe(0);
  });

  it("refuses a delivery signed outside the 300-second tolerance, either side of now, crediting nothing", async () => {
    const ada = await platform.signUp("ada");
    const event = paidCheckout(await platform.accountIdOf(ada.token), "cs_stale", 10_000);
    const now = Math.floor(Date.now() / 1000);
    // The margin past 300 seconds is wide so a slow run cannot bring a stamp back inside the window.
    for (const timestamp of [now - 600, now + 600]) {
      const delivered = await platform.deliver(event, timestamp);
      expect(delivered.status).toBe(400);
      expect(delivered.body.error.code).toBe("signature_expired");
    }
    expect(await ledgerFor("cs_stale")).toEqual([]);
    expect(await balanceOf(ada.token)).toBe(0);
  });

  it("credits nothing for a paid Checkout whose account does not exist", async () => {
    const delivered = await platform.deliver(paidCheckout("acct_nobody", "cs_nobody", 10_000));
    expect(delivered).toEqual({ status: 200, body: { received: true, credited: false } });
    expect(await ledgerFor("cs_nobody")).toEqual([]);
  });
});
