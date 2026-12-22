import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

/** Holds an account's balance row locked until `waiting` statements wait on it, then lets go. */
async function behindLock<T>(token: string, waiting: number, send: () => Promise<T>[]): Promise<T[]> {
  const accountId = await platform.accountIdOf(token);
  const locker = await openDatabase();
  try {
    await locker.query("BEGIN");
    await locker.query(`SELECT 1 FROM rally_balances WHERE account_id = $1 FOR UPDATE`, [accountId]);
    const sent = send();
    const deadline = Date.now() + 5_000;
    for (;;) {
      const result = await db.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%rally_balances%'`,
      );
      if (result.rows[0]!.waiting >= waiting) break;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${waiting} statements on the balance row.`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await locker.query("COMMIT");
    return await Promise.all(sent);
  } finally {
    await locker.end();
  }
}

async function balanceOf(token: string): Promise<number> {
  return (await platform.call("/console/api/account", { token })).body.balance_usd;
}

/** An account that bought $100 of credit and paid $8 of tax on top, by `paymentIntent`. */
async function buyer(name: string): Promise<{ token: string; paymentIntent: string }> {
  const account = await platform.signUp(name);
  const paymentIntent = `pi_${randomUUID()}`;
  const delivered = await platform.deliver(
    paidCheckout(await platform.accountIdOf(account.token), `cs_${randomUUID()}`, 10_000, { taxCents: 800, paymentIntent }),
  );
  expect(delivered.body).toEqual({ received: true, credited: true });
  return { token: account.token, paymentIntent };
}

function refunded(charge: string, paymentIntent: string, amountRefunded: number) {
  return { id: `evt_${randomUUID()}`, type: "charge.refunded", data: { object: { id: charge, payment_intent: paymentIntent, amount_refunded: amountRefunded } } };
}

function dispute(type: string, id: string, paymentIntent: string, amount: number, status?: string) {
  return { id: `evt_${randomUUID()}`, type, data: { object: { id, payment_intent: paymentIntent, amount, ...(status ? { status } : {}) } } };
}

describe("Stripe Tax, refunds and disputes", () => {
  it("asks Checkout to add tax on top, and credits the price before tax", async () => {
    const before = platform.stripe.checkouts.length;
    const { token } = await buyer("taxed");
    const sent = platform.stripe.checkouts[before]!;
    expect([sent.get("automatic_tax[enabled]"), sent.get("line_items[0][price_data][tax_behavior]")]).toEqual(["true", "exclusive"]);
    // $100 less the 8% fee; the $8 of tax is not credit.
    expect(await balanceOf(token)).toBe(92);
  });

  it("takes back a refund in proportion to what was charged, net of the fee, once per refunded total", async () => {
    const { token, paymentIntent } = await buyer("refunded");
    const charge = `ch_${randomUUID()}`;
    // Half of the $108 charged: half of the $92 credited.
    expect((await platform.deliver(refunded(charge, paymentIntent, 5_400))).body).toEqual({ received: true, debited: true });
    expect(await balanceOf(token)).toBe(46);
    expect((await platform.deliver(refunded(charge, paymentIntent, 5_400))).body).toEqual({ received: true, debited: false });
    expect(await balanceOf(token)).toBe(46);
    expect((await platform.deliver(refunded(charge, paymentIntent, 10_800))).body).toEqual({ received: true, debited: true });
    expect(await balanceOf(token)).toBe(0);
  });

  it("counts two refunds of one charge delivered at once against each other", async () => {
    const { token, paymentIntent } = await buyer("refunded-at-once");
    const charge = `ch_${randomUUID()}`;
    await behindLock(token, 2, () => [platform.deliver(refunded(charge, paymentIntent, 5_400)), platform.deliver(refunded(charge, paymentIntent, 10_800))]);
    expect(await balanceOf(token)).toBe(0);
  });

  it("takes back a disputed payment, and gives it back once when the dispute is won", async () => {
    const { token, paymentIntent } = await buyer("disputed");
    const id = `dp_${randomUUID()}`;
    expect((await platform.deliver(dispute("charge.dispute.created", id, paymentIntent, 10_800))).body).toEqual({ received: true, debited: true });
    expect((await platform.deliver(dispute("charge.dispute.created", id, paymentIntent, 10_800))).body).toEqual({ received: true, debited: false });
    expect(await balanceOf(token)).toBe(0);

    expect((await platform.deliver(dispute("charge.dispute.closed", id, paymentIntent, 10_800, "won"))).body).toEqual({ received: true, credited: true });
    expect((await platform.deliver(dispute("charge.dispute.closed", id, paymentIntent, 10_800, "won"))).body).toEqual({ received: true, credited: false });
    expect(await balanceOf(token)).toBe(92);
    const { ledger } = (await platform.call("/console/api/account", { token })).body;
    expect(ledger.map((row) => row.kind)).toEqual(["dispute_won", "dispute", "fee", "purchase"]);
  });

  it("logs a refund or dispute that matches no purchase, and nothing for one already applied", async () => {
    const { paymentIntent } = await buyer("unmatched");
    const charge = `ch_${randomUUID()}`;
    await platform.deliver(refunded(charge, paymentIntent, 5_400));
    const unknown = `pi_${randomUUID()}`;
    const early = `dp_${randomUUID()}`;
    const won = `dp_${randomUUID()}`;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const answers = [
        await platform.deliver(refunded(charge, paymentIntent, 5_400)),
        await platform.deliver(refunded(`ch_${randomUUID()}`, unknown, 5_400)),
        await platform.deliver(dispute("charge.dispute.created", early, unknown, 10_800)),
        await platform.deliver(dispute("charge.dispute.closed", won, unknown, 10_800, "won")),
      ];
      expect(answers.map((answer) => answer.body)).toEqual([
        { received: true, debited: false },
        { received: true, debited: false },
        { received: true, debited: false },
        { received: true, credited: false },
      ]);
      const logged = warn.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>).filter((line) => line.event === "rally_stripe_unmatched");
      expect(logged.map(({ type, payment_intent }) => [type, payment_intent])).toEqual([
        ["charge.refunded", unknown],
        ["charge.dispute.created", unknown],
        ["charge.dispute.closed", unknown],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps a lost dispute's debit", async () => {
    const { token, paymentIntent } = await buyer("dispute-lost");
    const id = `dp_${randomUUID()}`;
    await platform.deliver(dispute("charge.dispute.created", id, paymentIntent, 10_800));
    expect((await platform.deliver(dispute("charge.dispute.closed", id, paymentIntent, 10_800, "lost"))).body).toEqual({ received: true, credited: false });
    expect(await balanceOf(token)).toBe(0);
  });

  it("takes nothing for a refund of a payment that bought no credit", async () => {
    expect((await platform.deliver(refunded(`ch_${randomUUID()}`, `pi_${randomUUID()}`, 500))).body).toEqual({ received: true, debited: false });
  });
});
