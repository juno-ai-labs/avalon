import { runtimeDeferral } from "../lib/defer";
import { closeOrganizationBilling as closeWithoutBilling } from "./billing";
import type { GrantOverageCredit, GrantTrialMonths } from "@rally/contracts/billing";
import type { Env } from "../env";
import { diagnosticErrorCode, logWarn } from "../observability/logger";
import { settledBatches } from "../lib/settled-batches";
import { billingConfig, resolveBillingEnvironment } from "./billing-config";

const coordinator = (env: Env, workspaceId: string) =>
  env.BILLING_COORDINATORS.getByName(
    `${env.AVALON_REGION}:billing:${workspaceId}`,
  );

export const refreshOrganizationBilling = (env: Env, workspaceId: string, checkPayment = false) => coordinator(env, workspaceId).refresh(workspaceId, checkPayment);
export const setBillingOverages = (env: Env, workspaceId: string, enabled: boolean) => coordinator(env, workspaceId).overages(workspaceId, enabled);

/** Signup survives a provider outage; the scheduled actor retries the same
 * persisted award. Provision in the background so signup does not wait on Stripe. */
export function initializeOrganizationBilling(env: Env, workspaceId: string): void {
  if (!env.BILLING_CONFIG) return;
  runtimeDeferral(Promise.resolve().then(() => refreshOrganizationBilling(env, workspaceId)).catch(error => {
    logWarn(env, "billing_signup_pending", { workspace_id: workspaceId, error_code: diagnosticErrorCode(error, "billing_signup_failed") });
  }));
}

export const createCheckout = (
  env: Env,
  workspaceId: string,
  offerId: string,
  currency: string,
  overage: boolean,
) =>
  coordinator(env, workspaceId).checkout(
    workspaceId,
    offerId,
    currency,
    overage,
  );
export const createBillingPortal = (env: Env, workspaceId: string) =>
  coordinator(env, workspaceId).portal(workspaceId);
export const closeOrganizationBilling = (
  env: Env,
  workspaceId: string,
  actorUserId: string | null,
) =>
  env.BILLING_CONFIG
    ? coordinator(env, workspaceId).close(workspaceId, actorUserId)
    : closeWithoutBilling(env, workspaceId, actorUserId);

export const grantTrialMonths = (env: Env, workspaceId: string, input: GrantTrialMonths) =>
  coordinator(env, workspaceId).grantTrialMonths(workspaceId, input);

export const grantOverageCredit = (env: Env, workspaceId: string, input: GrantOverageCredit) =>
  coordinator(env, workspaceId).grantCredit(workspaceId, input);
export const expireOverageCredit = (env: Env, workspaceId: string, grantId: string) =>
  coordinator(env, workspaceId).expireCredit(workspaceId, grantId);

export async function syncSubscription(
  env: Env,
  customerId: string,
  subscriptionId: string,
) {
  const account = await env.DB.prepare(
    `SELECT b.workspace_id FROM billing_accounts b
    JOIN workspaces w ON w.id = b.workspace_id WHERE b.customer_id = ? AND w.region = ?`,
  )
    .bind(customerId, env.AVALON_REGION)
    .first<{ workspace_id: string }>();
  if (!account) {
    logWarn(env, "billing_webhook_unowned", { customer_id: customerId });
    return;
  }
  await coordinator(env, account.workspace_id).synchronize(
    account.workspace_id,
    customerId,
    subscriptionId,
  );
}

export async function billingAccountsToSettle(env: Env): Promise<string[]> {
  env = await resolveBillingEnvironment(env);
  if (!env.BILLING_CONFIG) return [];
  const sync = billingConfig(env).synchronization;
  const accounts = await env.DB.prepare(
    `SELECT w.id AS workspace_id FROM workspaces w
    LEFT JOIN billing_accounts b ON b.workspace_id = w.id
    WHERE w.region = ? AND (w.abandoned_at IS NULL
      OR (b.customer_id IS NOT NULL AND b.free_subscription_closed = 0 AND ?)
      OR EXISTS (SELECT 1 FROM billing_overage_subscriptions s WHERE s.workspace_id = w.id AND s.closed = 0)
      OR EXISTS (SELECT 1 FROM billing_terms t WHERE t.workspace_id = w.id AND t.final_invoice_finalized = 0))`,
  )
    .bind(env.AVALON_REGION, sync ? 1 : 0)
    .all<{ workspace_id: string }>();
  const ids = new Set(accounts.results.map((row) => row.workspace_id));
  if (sync) {
    // The usage database is regional too. Its outbox survives organization closure
    // and can receive a final queued event after subscription cleanup finishes.
    const pending = await env.USAGE_DB.prepare(
      `SELECT DISTINCT workspace_id FROM billing_usage_hours
      WHERE (error_code IS NULL OR error_code <> 'billing_usage_timestamp_expired')
      AND (confirmed_revision <> revision OR meter_id IS NULL OR meter_id <> CASE organization_pays WHEN 1 THEN ? ELSE ? END)`,
    )
      .bind(sync.organizationMeterId, sync.rallyMeterId)
      .all<{ workspace_id: string }>();
    for (const row of pending.results) ids.add(row.workspace_id);
  }
  return [...ids];
}

/**
 * LIMIT UNSET — open, enforcing nothing. Awaiting a value from the team; see
 * docs/adding-security-defensive-and-other-limits.md.
 *
 * Bounds: Organizations whose billing settlement the scheduled sweep runs at
 *   the same time.
 * Without it: every Organization in the region settles in the same instant
 *   each tick. Each settlement makes several Stripe calls, so a large enough
 *   region exceeds Stripe's rate limit on every tick, and the same
 *   settlements are skipped with a 429 each time rather than retried into
 *   success.
 * Direction: upper bound; the open value is +Infinity (one batch of all).
 * Trips: the sweep settles that many Organizations, waits for all of them,
 *   then starts the next batch; a tick lasts about five seconds per batch.
 * Derive from: Stripe's published live-mode rate limit against the Stripe
 *   calls one settlement makes and its ~5 s duration, and the batch count
 *   that keeps a tick well inside its five-minute interval.
 */
export const MAX_CONCURRENT_BILLING_SETTLEMENTS = Number.POSITIVE_INFINITY;

/**
 * Settle Organizations concurrently, `batchSize` at a time. Each settlement
 * runs in its own Organization's actor and writes only that Organization's
 * rows and Stripe customer, so nothing orders one after another. Awaiting them
 * in turn made the tick as long as the sum of every settlement (about five
 * seconds each); past five minutes it overran the next tick, whose
 * settlements then met the still running ones as `billing_busy`
 * (docs/stripe-billing.md).
 */
export async function settleBillingAccounts(env: Env, batchSize = MAX_CONCURRENT_BILLING_SETTLEMENTS) {
  const settlements = settledBatches(await billingAccountsToSettle(env), batchSize, async (workspaceId) => {
    try {
      await coordinator(env, workspaceId).settle(workspaceId);
    } catch (error) {
      logWarn(env, "billing_coordinator_failed", {
        workspace_id: workspaceId,
        error_code: diagnosticErrorCode(error, "billing_coordinator_failed"),
      });
    }
  });
  // Each step logs its own failure; a batch is drained only to start the next.
  for await (const batch of settlements) void batch;
}
