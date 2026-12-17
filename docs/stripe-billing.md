# Stripe billing

Billing attaches to an Organization, including a single-person Organization.
Membership never changes the subscription quantity. Stripe owns prices, currencies,
taxes, discounts, payment methods and invoices. With synchronization enabled it
also records free-account trials, earned awards and all recorded usage totals;
Rally retains its eligibility rules and audit ledger. Configuration is opt-in: existing deployments keep their
current behavior until `BILLING_CONFIG` is supplied.

## Where the code lives

`apps/api/src/services/billing.ts` owns the lifecycle, with `billing-config.ts` and
`stripe.ts` beside it. `billing-coordination.ts` routes writes to the regional
`BillingCoordinatorDO`, one actor per Organization. `stripe-billing-sync.ts` synchronizes free-account trial
records, allowance metadata and usage meters. `overage-credits.ts` owns operator credits and Stripe balance reads; `trial-months.ts` extends subscription-fee trials through the engineering MCP; `stripe-overages.ts` delivers eligible overages to their dedicated Stripe meter. The HTTP boundary is `routes/billing.ts`, the D1 schema is
`packages/db/migrations/0131_billing.sql` and `0132_signup_trials.sql`, and the shared desktop/browser UI is
`apps/desktop/src/renderer/components/organization-billing.tsx`.

## How it works

With `signupTrial` enabled, creating an Organization automatically provisions its
Stripe customer and monthly paid-plan subscription in the background. Signup
and seed work do not wait for Stripe; the plan updates when provisioning finishes. The
standard campaign selects Grow for two calendar months, with no card required.
The deadline is anchored to Organization creation and clamped at month end.
`startsAt` is a rollout cutoff: existing Organizations and engineering plan
overrides do not receive a retroactive award. `signup-trial.ts` persists the exact
request before creation; Stripe history and the receipt recover uncertain writes
without restarting the clock. Signup survives a provider outage and the scheduled
billing sweep retries provisioning. Pending awards retain their original terms
when campaign configuration changes.

Stripe owns `trial_end` and `trial_settings.end_behavior.missing_payment_method =
"cancel"`. Since a new customer has no billing address, automatic tax is initially
disabled and `cancel_at` also equals the trial deadline. Adding a default payment
method and a valid Stripe Tax location lets reconciliation enable configured tax
and remove that automatic cancellation, preserving all remaining trial time.
Administrators use **Add billing details** in Settings → Organization → Billing.
Signed `customer.updated` webhooks, Settings refresh and the scheduled sweep detect
readiness. Explicit earlier cancellations are preserved. Without
billing details, Stripe cancels and Rally returns the Organization to Start.
The trial consumes first-paid eligibility, including after cancellation; checkout
cannot add the legacy pilot coupon or another trial. MCP extra-month grants extend
both the trial and its automatic cancellation deadline.

`enforceUsageLimits: true` checks the exact recorded weekly Organization-paid cost
before new provider work. Included Grow usage remains available during the trial.
Overages require billing readiness and explicit administrator opt-in through
`POST /workspace/billing/overages`; first consent starts then, never retroactively.
Opted-in overages retain the existing settlement policy and separate metered
subscription, so the base-fee trial does not waive them. Without that opt-in, new
paid work stops at the included allowance until reset. Admission uses Rally's
ledger, with no Stripe calls on the inference path. Already admitted work can
finish and queued metering can lag; this is not an exact concurrent spending
reservation. Desktop and browser use the same server admission checks.

The following legacy trial/coupon behavior remains available for deployments that
have not enabled the signup campaign.

Administrators open Settings → Organization → Billing, select an offer and
optionally enable overages. Checkout always uses USD; the page has no currency
control and only lists offers that support USD. **Continue to checkout** and **Manage
billing** open Stripe as soon as the session URL returns; web reserves a tab on
click so popup permission survives the request. Returning to Settings refreshes
billing status. The base
quantity is always one. Checkout collects billing addresses and tax IDs and uses
Stripe's configured payment methods. Stripe Billing Portal manages payment
methods, invoices and existing subscriptions. Configure its allowed plan changes
to prices in Rally's offer catalog.

Billing settings remain visible when an action is unavailable. Disabled controls
show the blocking reason on hover and keyboard focus. The UI follows these rules:

| Control | When changes are available |
| --- | --- |
| All billing changes | Organization administrator, outside a support session, online, with billing loaded and no request in progress. |
| Checkout | No live subscription, an enabled USD catalog offer, and the checkout endpoint available. Stripe collects billing details. |
| Manage billing / Add billing details | A live subscription and the portal endpoint available, including past-due or paused subscriptions that need repair in Stripe. |
| Plan | Before checkout. Existing subscriptions show the current plan as read-only text and are managed in Stripe. The legacy plan picker is available only when billing is disabled. |
| Overages before checkout | A selected offer that supports overages in USD. Consent is passed to checkout; a saved payment method is not required yet. |
| Enable overages on a subscription | Active or trialing subscription, supported USD overages, billing readiness (payment method and any required tax location), and the overage endpoint available. Credits and remaining quota do not affect eligibility. |
| Disable overages on a subscription | Active or trialing subscription with consent already enabled and the overage endpoint available. Losing payment readiness or plan/currency eligibility must not block revoking consent. |
| Credits / Quota / Monthly usage | Read-only for all Organization members. Credits fetch on opening; refresh is unavailable during a fetch, a paused offline fetch, a support session, or when its endpoint is absent. Zero balances and usage remain visible. |

Start is the free default plan and requires no checkout. When synchronization is
enabled, it receives a Stripe customer and a separate zero-price subscription
record without collecting a card. This record is excluded from paid-subscription
eligibility and never consumes the first-paid pilot offer. The paid catalog maps
Grow, Max and Ultra to `growth`, `max` and `ultra`. Prices and included usage are
listed in [usage metering](usage-metering.md#plans); configure matching Stripe
prices before enabling billing. Changing a catalog entry does not migrate an
existing Stripe subscription to a new price.

The no-card trial starts at Organization creation. Defaults match the landing
page: 14 days, extended to 60 total days when three active members (the creator
and two teammates) join before expiry. Guests and pending invitations do not
qualify. A member added by address counts from the moment they are added,
whether or not they have signed in. The extension is earned once before a subscription is created; leaving
and rejoining cannot restart it. Membership triggers retain the active-member count at each qualifying transition,
even before a billing account exists. The first billing read can recover a team
formed on day 13 after a teammate leaves. Guest promotion and reactivation count
when they happen, not at an older join date. Existing relationships are first
recorded at migration; earlier membership transitions cannot be reconstructed. Open checkouts with older trial terms are expired and
recreated; a trialing subscription is extended if an older hosted checkout completed. Existing Organizations do not receive a new trial.
Stripe requires at least 48 hours for an explicit trial end; checkout in the last
two days rounds the remaining trial up to 48 hours, preserving the free trial.

When `pilotCouponId` is configured, every Organization's first paid monthly
subscription automatically receives that Stripe coupon. The pilot takes precedence
over the offer's ordinary coupon and promotion-code entry. Checkout collects a
payment method even when the first invoice is zero, starts the subscription
immediately, and does not stack the no-card/team trial. Included plan allowances
remain unchanged. Overage invoice items are explicitly non-discountable, including
on final cancellation invoices; the existing first-partial-period settlement policy
still applies.

Stripe's paginated subscription history decides first-paid eligibility, including
canceled subscriptions whose webhooks never reached Rally. A canceled pilot counts
as used even though its invoices were free. Zero-price Start subscriptions and
expired incomplete payments do not consume the offer. No browser date, signup
link or local-storage flag grants financial eligibility. Each Organization has its
own eligibility; this is not a once-per-person promotion. Subscription metadata
records the pilot coupon so reconciliation preserves its treatment after the
campaign is disabled. Re-subscribing after a paid subscription also cannot restart
the remaining no-card trial.

Signed subscription webhooks and scheduled/checkout recovery use the same reconciliation
path inside the Organization billing actor. Active/trialing subscriptions select
the configured offer; other states return to `unpaidPlan` (default `starter`).
Organizations without a subscription return to the unpaid plan, including legacy
self-service upgrades. An engineering-MCP plan change records an explicit override
that reconciliation preserves. No running work is suspended. Canceled and incomplete-expired subscriptions allow
fresh checkout. Recovery reads all history pages and closes canceled terms before
replacing the current subscription; late old events close only their own terms.
Offer metadata disambiguates offers sharing a price, and a price-only match must
be unique. Unknown customers/other deployments are acknowledged and logged.

Both self-service closure and operator retirement execute their D1 closure fence inside the same actor as checkout. A live subscription or
open checkout blocks closure before the last member loses access. Restore billing
configuration before closing an Organization with a previously created customer.
Synchronous closure never provisions a customer. Background reporting can create
one for retained usage from an Organization closed before its first sync. It cancels an existing zero-price record;
failed cleanup retries in the background. Closed accounts leave the sweep once
free-record cleanup and final paid invoices finish, but pending usage hours independently re-enroll
them, including queued usage that arrives after cleanup. Retirement can resume for
an already abandoned Organization with no billing account without provisioning one.

Optional USD overages use the existing weekly quota and anniversary-month ledger.
The first partial period after consent/paid activation is free. A scheduled job
snapshots every fully closed period after the configured settlement delay (14 days
by default, matching maximum usage queue retention) and adds an invoice item to
the subscription's next invoice. Billable intervals stop when consent is removed, the plan/currency no longer supports
overages, or the subscription leaves active/trialing status. Resumption starts a new interval
and waives its first partial period; suspended gaps never become debt. The prior
interval retains its cutoff and quota before any entitlement downgrade.
Terms start when the opted-in subscription becomes active or trialing, without waiting
for subscription fees to begin. Trialing paid plans retain their included allowance
and billable overages; a free account without checkout has no overage consent. Paid terms are stored per subscription, independently
of the current account. If activation was missed before cancellation, paid Stripe
subscription invoice periods recover the start, including zero-total pilot and trial invoices.
An incomplete unpaid subscription has no paid invoice evidence and does not prove activation.
Cancellation records Stripe's `ended_at` and the quota
from the cutoff week's recorded quota, falling back to that subscription's
offer if no rollup exists. After the delay, the final partial month is calculated from
retained usage events through that cutoff; later usage is excluded. A final
standalone invoice includes remaining pending items for this Organization's Stripe
customer, uses the saved payment method when available, and is finalized for
collection. Re-subscription preserves the previous subscription's settlement.
A recorded final invoice retries finalization without recalculating usage, so
expired raw history cannot reopen an already snapshotted obligation. Prices and
quantities are frozen in permanent receipts. A retry first searches Stripe invoice-item metadata since the closed period ended, even beyond Stripe's
24-hour idempotency retention, before issuing another write. No current-period
estimate is charged. Currency conversion is not guessed: non-USD plans cannot opt
into overages yet. The existing weekly allowance values remain defined by the
usage plan contract; changing Stripe prices does not change those allowances.

### Synchronization and source of truth

Set `synchronization` to provision every local Organization in Stripe on the
existing five-minute scheduled tick, including accounts that never open billing.
`pnpm env:sync` copies the optional server keys and preserves the JSON catalog
through local dotenv encoding. Status GETs refresh through the billing actor when signup trials, usage enforcement
or a live subscription require reconciliation; otherwise they use stored state.
A focus listener refreshes status on return from Stripe. Webhooks and scheduled
recovery refresh paid lifecycle state even without usage synchronization. Profile
synchronization is separate, so a bad free price cannot block checkout or closure.
Customer metadata search and subscription discovery recover lost create receipts
beyond Stripe's idempotency window without scanning all customers. Search is
eventually consistent; the stable creation key covers immediate retries. The Organization actor serializes all external writes. Usage reporting runs even if
profile synchronization fails; an empty usage outbox makes no meter-definition calls.

The separate zero-price subscription has `billing_role=free_record`. It records
the no-card trial and earned team extension; its metadata keeps the original
start, base deadline, team deadline and qualification rule even when initial sync
happens after expiry. A persisted award receipt prevents repeatedly applying the
same deadline, so subsequent edits to the free-record trial deadline in Stripe
refresh Rally's checkout cache. Paid subscriptions and pilot coupons retain their
existing lifecycle. Before Checkout, the free subscription is canceled and retained
as award history, releasing Stripe's active-subscription currency restriction. A durable
marker prevents cron recreating it while Checkout is pending. If paid checkout happened
before the free record existed, awards are recorded on the Stripe customer without
creating a conflicting free subscription. The Stripe customer name follows the
Organization name. Customer metadata shows the current plan, included allowance,
weekly allocation, quota anchor, paid/free subscription IDs, available pilot
coupon and meter IDs. Use the Rally usage ledger for current delivery diagnostics.
Older Stripe customers can still carry the last published usage-hour counts.

Every accepted usage event atomically updates `billing_usage_hours` through a
usage-database trigger. Separate Organization-paid and Rally-paid totals are
kept per UTC hour, including free accounts, trial/pilot periods, included usage
and overages. These permanent totals and their revisions form the delivery outbox;
pruning raw events after 90 days does not remove pending or confirmed totals.
Migration 0004 backfills the retained event ledger before installing the trigger.

Two dedicated Stripe meters use `event_time_window=hour` and sum aggregation.
Each send contains the **absolute** micro-USD total for its hour. Stripe replaces
the earlier value for that hour, so replay after an uncertain response cannot
add the same usage twice, even after its 24-hour identifier-deduplication window.
A retry uses a fresh event identifier; replay safety comes from Stripe's
[hourly replacement semantics](https://docs.stripe.com/billing/subscriptions/usage-based/meters/configure).
A late event increments the revision and causes the complete total to be resent.
A receipt for an older revision cannot acknowledge a concurrent ledger update.
Only customer IDs, timestamps and aggregate cost values leave Rally; detailed
per-event identities remain in its ledger/lakehouse.

Stripe processes events asynchronously. The background synchronizer reads meter
summaries before marking a revision confirmed. A mismatch stays pending and
visible for reconciliation. **Sync errors and mismatches do not block overage
invoicing.** Settlement continues independently using Rally's existing weekly
allowance and closed-period calculation; the reporting meters are not attached to
billable prices, which would charge the same usage again.

Stripe is the operational record for customers, trial awards, subscription
state, applied promotions, reported usage totals, invoices and payments. Rally's
ledger remains the audit/replay source and calculates the existing allowance and
overage rules. This does not migrate that custom arithmetic to Stripe prices or
credit grants. Synchronization is eventual, and its pending/error state matters
when comparing the two systems.

Stripe accepts usage timestamps only within the past 35 days. Older unsent hours
remain in the outbox with terminal `billing_usage_timestamp_expired`; later ticks
skip them while diagnostics continue to count them. They are never
re-timestamped into today's usage. Events already pruned before migration 0004
remain in the lakehouse and rollups, not in Stripe's event history. This provider
boundary means historical completeness cannot be claimed simply by enabling the
integration. Unknown-cost events and failed producer queue sends retain the
existing usage-metering limitations.
Stripe documents the ingestion window and asynchronous processing in
[recording usage](https://docs.stripe.com/billing/subscriptions/usage-based/recording-usage-api).

### Recovery

- `billing_usage_hours` records the current total/revision, meter, last sent and
  confirmed revisions/times, and a diagnostic error code. Inspect rows whose
  confirmed revision differs from the current one, or whose meter differs from
  the configured payer meter. The row error codes identify failed hours.
- An interrupted send is replayed automatically. A successful send awaiting
  aggregation is rechecked on later ticks. Provider failures remain pending and
  retry without preventing the next hour or Organization from synchronizing.
- For an asynchronously rejected event, fix the provider/configuration cause,
  then set that hour's `sent_revision=0, confirmed_revision=0` to replay its
  absolute total. Do not edit the amount or raw ledger to hide a discrepancy.
- Before changing meter IDs, plan the historical migration: events older than
  Stripe's 35-day ingestion window cannot be silently copied into a new meter.
  Use the retained audit history for an operator-led financial adjustment where
  needed; a current-timestamp event is not a historical backfill.

## Overage credits

Rally's internal engineering MCP exposes `grant_overage_credit`,
`inspect_overage_credits` and `expire_overage_credit`. These tools require the
engineering Cloudflare Access identity; Organization membership never grants
permission to issue money. For example, grant $100 of future overage invoice
credit with:

```json
{
  "orgId": "<organization UUID>",
  "operationId": "<new UUID; reuse this on retries>",
  "amountCents": 10000,
  "reason": "Service incident credit",
  "expiresAt": "2027-02-01T00:00:00Z"
}
```

`expiresAt` is required: choose any future date no more than two calendar years
from creation, measured in UTC (February 29 clamps to February 28). Retries keep
the original expiration, including when recovering a grant after it has expired.

For an older operation accepted without `expiresAt`, call `inspect_overage_credits`
with its `orgId` and original `operationId`. This looks up the saved Stripe grant
ID or the operation's receipt without issuing credit or changing accepted terms.
Unknown operations are rejected; an empty `grants` list means no matching Stripe
receipt was found. It does not authorize reissuing under a new ID. Historical
grants remain readable and can be expired explicitly.

The amount is USD invoice credit, not effective usage or
included allowance. Grants do not enable overages, change the plan, or reduce
subscription fees. The bridge records the operator, operation ID and financial
receipt in the independent audit database; the reason is stored in Stripe
metadata and omitted from customer responses and operational logs. D1 stores
immutable grant requests and Stripe IDs, not a second balance. On an uncertain
outcome, reuse the same operation ID and arguments: paginated Stripe receipt
lookup recovers the grant even after its idempotency retention expires.

Stripe owns the promotional credit grant, remaining balance, expiry and invoice
application. Scope is the dedicated overage **price**, not all metered prices.
Organization members can read grants and available balances on the Billing page
in both desktop and web. Credits load automatically on opening; a small refresh
icon requests a fresh balance. Initial reads show skeletons, and refreshing keeps
the last balance visible. These reads go to Stripe. Grants created directly in
Stripe appear too if their USD scope contains only this Organization's configured
or previously used overage prices. General customer invoice-balance credits are
excluded because they can also offset subscription fees. Expiring a grant removes
its unused balance; it does not reverse credit already applied to finalized invoices.

Native [Stripe credit grants](https://docs.stripe.com/billing/subscriptions/usage-based/billing-credits)
apply only to metered subscription items using Billing Meters, not one-time invoice
items. Enable this path by creating a dedicated hourly pre-aggregated sum meter
and a monthly recurring metered USD price of **$0.000001 per unit**
(`unit_amount_decimal: "0.0001"` cents), with no quantity transform, the correct tax
code and tax behavior. Add:

```json
"overageCredits": {
  "priceId": "price_REPLACE_METERED_OVERAGE",
  "meterId": "mtr_REPLACE_BILLABLE_OVERAGE"
}
```

Set each participating offer's `overagePriceId` to that price. Never attach either
all-usage reporting meter to this price: only settled, opted-in overages belong
on the billable meter. Keep the overage product out of Portal plan changes and
scope subscription-fee coupons to plan products. Use a new meter when changing
the metered price, and retain the configuration until old terms settle. Existing
grants remain scoped to their original price; changing prices does not transfer
unspent credit automatically.

Settlement keeps the weekly allowance, consent intervals, cancellation cutoff,
first-partial-period waiver and configured delay. Positive closed-period receipts
are submitted to a separate monthly Stripe subscription marked `billing_role=overage`.
It has no fixed fee, copies the paid subscription's default payment method when
present, and explicitly clears inherited customer discounts before reporting.
It is excluded from plan entitlement, paid-pilot eligibility and Organization
closure checks. This separate subscription permits delayed usage from a canceled
plan to be invoiced as a credit-eligible metered item. The overage line is billed
on its calendar-month invoice after settlement, which can be later than the base
plan invoice. Stripe applies credits on finalization, after discounts and before
tax; Stripe's normal invoice finalization delay must remain enabled so asynchronous
meter events can arrive. While USD overage billing remains active, Stripe's
active-subscription currency restrictions can delay checkout in another currency.

The delivery timestamp is persisted after the metered subscription exists.
Receipts are summed per customer/price/hour and sent as absolute hourly values;
replays replace rather than add, including a response lost for more than 24 hours.
Meter acceptance records delivery; **no Stripe usage-summary comparison gates
collection**. The reporting-only reconciliation path stays independent. Once all
paid terms are settled, Rally schedules the overage subscription to end at its
period boundary; Stripe owns the final invoice and credit application. Native
terms' `final_invoice_finalized` marker means settlement was handed to Stripe,
not that payment succeeded. Failed scheduling remains eligible for the sweep.
An externally canceled overage subscription or an unsent event older than Stripe's
35-day ingestion window surfaces a named billing error for operator repair. Do not
move an uncertain event into a new period: it may already have been charged.
Review failed deliveries across invoice finalization against Stripe before a
manual adjustment; late events cannot amend a finalized invoice.

Before live activation, verify with Stripe test clocks: an unused grant, partial
redemption and remaining balance, expiry, two fee-only pilot invoices, cancellation
with delayed usage, no duplicate charge on replay, and correct tax treatment.
Automated tests use Stripe HTTP doubles; no live Stripe resources are provisioned
by a code deployment.

## Additional trial months through Engineering MCP

`grant_trial_months` grants extra calendar months without the base subscription
fee. It requires an existing active or trialing monthly paid plan, plus the
engineering Access identity. Start is already free; an Organization without a
paid subscription first chooses its plan in Checkout. For example:

```json
{
  "orgId": "<organization UUID>",
  "operationId": "<new UUID; reuse this on retries>",
  "months": 2,
  "reason": "Additional evaluation time"
}
```

The grant begins after the latest of Stripe's current paid period, existing trial
end and remaining repeating 100% plan discount (including the pilot). It adds
calendar months in UTC, clamping to the last day of a shorter month. The result
returns the previous covered-through date and the awarded trial end. This is an
immutable award receipt, not a live status snapshot. Stripe's subscription is the
authority for subsequent date edits.

Rally sets the base subscription's `trial_end` with `proration_behavior=none`.
It does not refund already issued invoices, replace coupons, change plan prices,
change included allowance or turn on overages. Other coupons retain their original
expiry dates; the trial extension does not lengthen partial-discount campaigns.
Normal base-fee invoicing resumes at Stripe's new trial end. Opted-in overages stay
billable during both ordinary and operator-extended trials, under the same quota,
first-partial-period waiver and settlement delay as paid periods.

Organizations with overages enabled must use the configured dedicated metered
overage price, validated before the grant. That subscription continues charging
usage while the base subscription is trialing; legacy invoice items would otherwise
wait for the base subscription's next invoice. Keep the plan and overage products
separate in Stripe. A canceling subscription must be resumed first. Annual prices,
non-active subscriptions and unbounded/once-only full fee discounts require an
operator to resolve the existing billing terms before adding months. Stripe's own
trial-duration limits still apply.

The organization actor serializes grant, checkout and settlement. An independent
audit attempt precedes the write and a result records the operator, months and
Stripe subscription deadline. D1 retains the original request, fixed target date
and delivery result in `billing_trial_operations`. A retry never calculates another
N months from the newly extended date. Pending requests must be recovered using
the original operation ID before a new grant; definitive Stripe parameter refusals
are terminal and permit a corrected request with a new ID. A lost response is
recovered from Stripe's deadline and operation marker. If the subscription was
canceled before delivery, the grant does not restart it.

## Billing administration through Engineering MCP

Operators use the authenticated engineering bridge; Organization administrators
continue using Checkout and Billing Portal. The eight administration tools are:

| Tool | Effect |
| --- | --- |
| `inspect_org_billing` | Live Stripe subscriptions and paginated invoices with charge IDs, Rally entitlement/overage state, and pending operator operation IDs. |
| `change_subscription` | Change an existing paid plan with explicit `none`, `create_prorations`, or `always_invoice`; cancel now or at period end; undo scheduled cancellation; replace or remove a base-subscription coupon. |
| `refund_payment` | Refund an explicit amount in the charge's currency to its original payment method, after checking Organization ownership. |
| `correct_invoice` | Void an open invoice, mark it uncollectible, or issue a credit note on an open/paid invoice. The paid portion is explicitly refunded or credited to the general customer balance. |
| `inspect_billing_catalog` | Read the effective regional offers, pilot coupon, and revision, plus live price amounts, currency options, intervals, tax behavior and coupon terms. |
| `create_billing_price` | Create a new recurring price on an existing plan product, with explicit currency, interval, amount and tax behavior. Does not publish or migrate subscriptions. |
| `create_billing_coupon` | Create a percentage coupon for selected paid plan products, with once, repeating-month, or forever duration. Does not activate it. |
| `configure_billing_catalog` | Publish offers and pilot configuration using the inspected revision; update Portal's editable monthly plan prices and retain historical offer mappings. |

Every write requires a reason and UUID `operationId`. MCP registrations preserve the full strict input schema, so undeclared fields such as `dryRun` are rejected before any financial action. Reuse both the ID and exact
arguments after an uncertain result. The amount fields are **minor units of the
Stripe resource's currency**, not effective usage or always USD cents. Refunds do
not cancel a subscription or correct invoice accounting. Use a credit note when
correcting an invoice; general customer-balance credits can also pay plan fees,
whereas `grant_overage_credit` remains scoped only to metered overages. A refund
receipt with `pending` status is not proof that funds reached the customer's bank.

Subscription mutations require the exact current paid subscription ID, excluding
the free record and separate overage subscription. Immediate cancellation sends
`prorate=false` and `invoice_now=false`: it creates no automatic refund, and prior
overage obligations remain eligible for ordinary delayed settlement. An already
canceled subscription cannot be resumed; the administrator starts a new Checkout.
Plan changes use `payment_behavior=error_if_incomplete`, retain quantity one, and
reconcile Rally immediately. Explicit usage-plan overrides are preserved. A pending
trial-month grant must be recovered before another subscription mutation.

The regional billing actor also has a dedicated `<region>:billing:catalog`
instance for catalog writes. `billing_catalog` holds a versioned commercial
override; `BILLING_CONFIG` still enables billing and owns credentials, meters,
trial defaults and other infrastructure settings. Each billing operation resolves
one catalog snapshot; the next operation sees a newly published catalog without
a process cache or redeploy. Disabled offers remain available to reconciliation
and settlement. Publishing cannot delete an old offer or change its plan, price
or overage price. Create a new price and offer ID, disable the old offer, then
publish both. Existing subscribers are only repriced by an explicit subscription
change. New quota tiers and allowance amounts still require code changes.

A typical price change is `inspect_billing_catalog`, `create_billing_price`, then
`configure_billing_catalog` with the inspected revision and the complete offer
list. The source offer selects the existing plan product. New currency prices can
be published as new offers. Annual prices require disabling new monthly pilot awards; existing discounts
remain attached. Operator plan changes reject longer billing intervals while an
applicable repeating discount is active. Applying a repeating coupon to a longer
interval is also refused, including offer coupons at publication. Portal exposes
only monthly prices, because it cannot run Rally's discount check before a plan
change. Annual prices remain available through Checkout and eligible operator
changes; trial-month grants continue to require monthly plans. Coupons are scoped to plan
products, and catalog publication rejects pilot coupons that do not cover the
active paid products. Set `pilotCouponId: null` to stop new pilot awards. Existing
discounts and already-open Checkout Sessions keep their terms until refreshed or
expired. These tools do not edit the landing page's static pricing/pilot copy.

`billing_admin_operations` records immutable intent, frozen provider arguments,
and result receipts. One unresolved operation blocks further administration in
that scope. A lost response is recovered from Stripe metadata, the invoice's
terminal state, or the canceled subscription. After Stripe's guaranteed 24-hour
idempotency window, missing proof yields `billing_operation_uncertain_expired`
instead of repeating a financial write. Inspect the pending operation and Stripe
before repairing such an exceptional receipt. Provider refusals persist a terminal
error so a new operation ID can make a corrected request. A completed receipt is
returned unchanged; subscription replay also repairs local reconciliation.

Portal publication precedes the D1 catalog commit, so those authorities are not
atomic. A temporary failure can leave Portal updated before Checkout. Retrying
the same operation recovers Portal's durable operation marker, commits the saved
catalog, and finishes the receipt. Revision checks reject stale edits. The
operator audit admits each write before effects and records only receipt IDs,
action, status and operator identity; reasons stay out of audit/log metadata.

The runtime Stripe restricted key needs the existing customer/subscription reads
and subscription writes, plus Charges read, Refunds write, Invoices/Credit Notes
write, Products read, Prices write, Coupons write, and Billing Portal configuration
write. Configure these permissions before deploying the new tools; no Cloudflare
administration credential is added to the MCP Worker. Tax registrations remain a
Stripe account responsibility. Creating an inclusive/exclusive price does not
register the business or enable tax collection.

## Invariants

- Client input selects catalog offer IDs, never Stripe price IDs or amounts.
  Otherwise a caller could buy an arbitrary price. Tests cover rejected selections.
- Active Organization members can read billing status and credits. Only
  administrators can create checkout/portal sessions or change overage consent.
  Support sessions cannot access billing reads or writes.
- Checkout never grants an entitlement; verified Stripe subscription state does.
- A matching open checkout is reused; changing offer, currency or overage consent
  expires the old session before preparing its replacement inside the same actor.
- Overage receipts are immutable in quantity and price. Retrying cannot reprice an
  already charged period. Tests cover replay and pre-consent exclusion.
- Billing does not run on the inference request path. A Stripe outage cannot fail
  a model call.

## Boundary

`GET /workspace/billing` and `GET /workspace/billing/credits` are authenticated
member reads. `POST /workspace/billing/checkout`, `POST /workspace/billing/portal`
and `POST /workspace/billing/overages` require an administrator. Credit, trial-month, subscription, refund, invoice and catalog writes exist only on the internal engineering bridge.
`POST /stripe/webhook` bounds the raw body with the shared `PROVIDER_WEBHOOK_MAX_BYTES` limit before verifying the Stripe signature. Oversized signed or unsigned requests return 413. Configure separate webhook
secrets/endpoints for each owning deployment if more regions are introduced.
The current deployment is Global. Standard member plan changes are rejected while
billing is configured; the engineering operator plan override remains available.

This module uses [usage metering](usage-metering.md), not provider invoices, for
usage totals. Enterprise contracts are offers configured by operators, mapped to
an existing quota plan. Consolidated invoicing across multiple Organizations and
custom quota plan definitions are not implemented.

## Failure modes and limits

Stripe errors carry HTTP status and allowlisted provider type/code plus declared
request fields; arbitrary metadata keys and provider messages are withheld. Each
Organization's scheduled failure is logged with its workspace ID and does not
stop any other Organization. The sweep settles Organizations concurrently, each in
its own actor, in batches of `MAX_CONCURRENT_BILLING_SETTLEMENTS`, so a tick
takes as long as its slowest settlement per batch rather than the sum of all of
them.

Billing writes run to completion inside one `BillingCoordinatorDO` per Organization.
Concurrent calls receive `billing_busy` and can retry once the current operation
finishes. Its actor-local busy flag is released even on failure. Runtime restart
destroys both the executing code and that flag,
so no D1 lock survives a crash and no guessed lease can overlap a live writer.
Interactive calls use RPC because the administrator needs the URL or closure result;
the scheduled sweep retries unfinished D1/Stripe receipts on its next tick. Provider
writes still require idempotency and receipt discovery: actor serialization cannot
make Stripe and D1 one transaction. Checkout saves its exact request before sending it. After an uncertain result,
recovery discovers the open session or replays that same request and idempotency key
before accepting changed terms; an incompatible session is then expired. An
outstanding request also blocks closure until recovered. Billing actors remain reachable after the
Organization's content objects are retired, so late usage and final invoices can finish.

Unknown/ambiguous prices fail reconciliation: retain retired offers with
`enabled: false`. Extraordinary usage arriving after settlement needs manual
adjustment. The cancellation cutoff reader requires the cutoff week to remain in
the 90-day event-retention window; after that it fails closed with
`billing_cutoff_history_expired` rather than charging post-cancellation usage.
Recover from the retained usage lakehouse before collecting that exceptional tail.

## Testing

`apps/api/test/billing.test.ts` exercises real migrated SQLite and a fake Stripe
HTTP service: eligibility, checkout recovery, lifecycle transitions, authorization,
billable intervals, missed activation, old-subscription cutoffs, lazy trial awards, operator retirement,
provider-free status reads and isolated settlement.
`test-workers/billing-coordinator.test.ts` exercises real actor serialization,
restart recovery after an uncertain provider response, and signed webhook dispatch/tampering through Hono and the actor.
`test/stripe-billing-sync.test.ts` covers profile recovery, awards, first-paid
eligibility, hourly delivery, delayed aggregation, replay, concurrent updates,
retention, terminal expiry, closed-account cleanup, settlement continuing
through sync failures, Organization renames, and usage reconciliation without
customer metadata writes.
`test/trial-months.test.ts` covers fixed fee-waiver deadlines, remaining pilot
coverage, calendar-month clamping, uncertain writes, cancellation and billable
overages during trials. The workerd operator suite covers its audited MCP bridge.
`test/overage-credits.test.ts` covers scoped grants, lost-response recovery, expiry, authorization, native metered settlement, cancellation and hourly replacement. `test-workers/overage-credits.test.ts` runs audited operator writes through the real billing actor and verifies serialization and regional fencing.
`test-workers/usage-ledger.test.ts` proves the hourly outbox and rollup remain
atomic when queue batches overlap on real D1. The usage and
access-revocation suites cover their shared boundaries. Renderer tests cover the
single-click handoff and its failure/cleanup paths, focus refresh and the legacy
picker after a failed status read.
Live Stripe and a full authenticated desktop/browser flow remain activation checks.

## Full-feature rollout order

1. **Prepare an isolated Stripe sandbox and Rally test deployment.** Use separate
   D1 databases and Stripe customers from production: stored customer/subscription
   IDs belong to one Stripe account and mode. Do not swap a test secret for a live
   secret on an already populated billing database.
2. **Create the Stripe catalog.** Configure monthly licensed prices for Grow
   ($100), Max ($250) and Ultra ($1,000), quantity one per Organization. Start is
   the built-in $0 plan with $40 effective usage. Add a separate $0 monthly
   licensed price for free-account/trial records. Included usage is $200/$500/$2,000
   for the paid tiers; Rally's existing weekly allocations remain $50/$125/$500.
   Set desired currency options on each paid price and include exactly those
   currencies in Rally's offer configuration.
3. **Create three separate meters.** All use hourly pre-aggregation, sum
   aggregation, customer mapping by Stripe customer ID and integer micro-USD
   values. Two report all Organization-paid/Rally-paid usage and never attach to
   billable prices. The third bills only settled overages: attach it to a separate
   monthly metered USD price with `unit_amount_decimal: "0.0001"` cents and no
   quantity transform. Configure product tax codes and tax behavior.
4. **Create promotions and payment settings.** The pilot coupon is 100% off,
   repeating for two months, scoped to paid plan products. Enable card collection,
   Billing Portal payment-method/invoice/cancellation controls, and plan changes
   among the configured monthly prices. Keep free-record and overage products out
   of plan changes. Configure Stripe Tax registrations and supported payment
   methods/currencies for the countries being served.
5. **Deploy schema and code before enabling billing.** Merge the reviewed PR and
   use the API deployment workflow with migrations enabled. Apply regional
   migration 0131 and usage migrations 0003/0004, register `BillingCoordinatorDO`,
   deploy the regional API, then the Engineering MCP. The workflow orders the MCP
   after the regional API. Release the browser and desktop clients with contract
   15 and the shared billing settings; publish the matching landing-page prices.
6. **Wire the regional Worker to Stripe.** Register `<regional API base URL>/stripe/webhook`
   for `customer.subscription.created`, `.updated` and `.deleted`. Set
   `STRIPE_SECRET_KEY` and the endpoint's `STRIPE_WEBHOOK_SECRET` in that API
   Worker's secret store. Add the complete `BILLING_CONFIG` last, with the offer
   catalog, `pilotCouponId`, `synchronization` and `overageCredits` IDs below.
   The MCP uses its private regional binding and needs no Stripe key of its own.
   Server-only configuration can also be stored as a Worker secret so ordinary
   deploys preserve it. Never use `VITE_` variables for these values.
7. **Verify the complete sandbox flow.** Check free-account and earned-team trial
   records; all three paid plans; first-paid pilot and repeat-signup exclusion;
   card updates and invoices from both clients; ordinary and extra trial-month
   overages; credit grant, partial redemption and expiry; cancellation tails;
   duplicate webhook/request recovery; and a foreign-currency checkout. Verify a
   paid or trialing Organization retains its plan allowance after `grant_trial_months`.
   Use Stripe test clocks with matching Rally fixture timestamps; advancing only
   Stripe's clock does not advance Rally's settlement clock. Verify actual Stripe
   invoices and taxes, not only local counters.
8. **Provision live resources and activate.** Repeat the approved configuration
   using live Stripe IDs/keys in the production deployment, whose billing state
   must contain live IDs only. The existing five-minute scheduled Worker starts
   profile/usage synchronization and settlement when `BILLING_CONFIG` is present.
   Verify signed webhook deliveries and financial failures in Worker logs. Refresh
   the Engineering MCP connection/tool catalog after deployment to discover
   `grant_trial_months`, `grant_overage_credit`, `inspect_overage_credits` and
   `expire_overage_credit`.

From the repository root, the secret prompts for the existing Global API Worker
are (supply secret values through the secure prompts, not chat or source control):

```sh
pnpm --filter @rally/api exec wrangler secret put STRIPE_SECRET_KEY --config wrangler.global.jsonc
pnpm --filter @rally/api exec wrangler secret put STRIPE_WEBHOOK_SECRET --config wrangler.global.jsonc
pnpm --filter @rally/api exec wrangler secret put BILLING_CONFIG --config wrangler.global.jsonc
```

Omitting `BILLING_CONFIG` keeps billing disabled. A live deployment is not a
sandbox: do not test collection with production customers. Resource provisioning,
secrets, signed webhook delivery and real Stripe invoice validation are activation
work, not effects of merging the code alone.

## Configuration and activation

1. Max/Ultra usage requires desktop/browser contract 15. Older clients receive
   `client_update_required` on those usage reads and skip those socket snapshots;
   other plans and app activity retain their existing compatibility.
   Apply regional and usage D1 migrations, including usage migration 0003 for
   Max/Ultra plan history and 0004 for the permanent hourly usage outbox. Keep billing disabled until setup is complete.
2. Create recurring organization prices in Stripe for Grow, Max, Ultra and negotiated
   offers. Add currency options to those
   prices; amounts and tax behavior live in Stripe.
3. Set Worker secrets `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` using the
   secret store, never a `VITE_` variable. Subscribe the webhook to
   `customer.subscription.created`, `.updated`, `.deleted`, and `customer.updated`.
4. Enable the Billing Portal, Stripe Tax registrations in the jurisdictions where
   required, and supported payment methods. Worldwide availability is subject to
   Stripe's country, currency and payment-method coverage.
5. Set `BILLING_CONFIG` to JSON such as:

```json
{
  "returnUrl": "https://app.rallywith.ai",
  "automaticTax": true,
  "unpaidPlan": "starter",
  "trialDays": 14,
  "teamTrialDays": 60,
  "teamTrialMembers": 3,
  "settlementDelayDays": 14,
  "enforceUsageLimits": true,
  "signupTrial": {"offerId":"grow","currency":"usd","months":2,"startsAt":"2026-11-13T00:00:00Z"},
  "synchronization": {
    "freePriceId": "price_REPLACE_FREE_RECORD",
    "organizationMeterId": "mtr_REPLACE_ORGANIZATION",
    "rallyMeterId": "mtr_REPLACE_RALLY"
  },
  "overageCredits": {
    "priceId": "price_REPLACE_METERED_OVERAGE",
    "meterId": "mtr_REPLACE_BILLABLE_OVERAGE"
  },
  "offers": [
    {"id":"grow","name":"Grow","plan":"growth","priceId":"price_REPLACE_GROW","currencies":["usd"],"overagePriceId":"price_REPLACE_METERED_OVERAGE"},
    {"id":"max","name":"Max","plan":"max","priceId":"price_REPLACE_MAX","currencies":["usd"],"overagePriceId":"price_REPLACE_METERED_OVERAGE"},
    {"id":"ultra","name":"Ultra","plan":"ultra","priceId":"price_REPLACE_ULTRA","currencies":["usd"],"overagePriceId":"price_REPLACE_METERED_OVERAGE"}
  ]
}
```

To synchronize free accounts and all recorded usage, create a dedicated **$0
monthly licensed price** on a separate trial-record product. Exclude that product
from the Billing Portal's editable subscription products; it must stay free.
Create two reporting-only Stripe meters with sum aggregation and
`event_time_window: "hour"`, one for Organization-paid micro-USD and one for
Rally-paid micro-USD. Do not attach these meters to billable prices. Add:

```json
"synchronization": {
  "freePriceId": "price_REPLACE_FREE_RECORD",
  "organizationMeterId": "mtr_REPLACE_ORGANIZATION",
  "rallyMeterId": "mtr_REPLACE_RALLY"
}
```

The API validates the free price and meter ingestion mode before provisioning or
sending. Use separate Stripe resources per deployment/account; keep webhook
routing aligned with Organization ownership. Verify in test mode that free
records remain zero-price, team awards update their trial, the pilot remains
available at paid checkout, and repeated hourly totals replace rather than add.
Omitting `synchronization` preserves the earlier checkout-only integration.

For the automatic no-card campaign, apply migration 0132 and deploy the API before
setting `signupTrial` and `enforceUsageLimits`. Choose the actual rollout timestamp
for `startsAt`; the example date is not a required campaign start. The selected
price must be monthly and licensed. Enable payment-method and billing-address
updates in the Billing Portal and preserve trials when changing plans. No new
product or coupon is required. Set `pilotCouponId: null` in an existing persisted
catalog (or omit the Worker field before catalog publication) when replacing the
legacy checkout offer. Existing discounts remain intact.

`configure_billing_catalog` can publish `signupTrial` with its offer, currency,
calendar-month count and cutoff; `signupTrial: null` disables new awards. Omitting
it preserves the current campaign. Existing awards and pending persisted requests
retain their terms. `enforceUsageLimits` remains deployment configuration.

To enable the legacy checkout-only two-month pilot, create a Stripe coupon with `percent_off: 100`,
`duration: "repeating"`, and `duration_in_months: 2`, then add its ID as the top-level
`pilotCouponId` in `BILLING_CONFIG`. Use monthly prices (`interval: "month"`,
`interval_count: 1`); checkout rejects annual/multi-month pilot prices because a
percentage coupon would otherwise waive the entire longer invoice. Scope the
coupon to the subscription products if desired, including all three paid plans.
Percentage discounts work across the catalog's supported currencies. Stripe owns
the discount duration/percentage and returns billing to the normal subscription
price when it expires. Keep the landing claim aligned if those terms change.

Before any operator catalog is published, omit `pilotCouponId` from
`BILLING_CONFIG` to stop new pilot checkouts without removing existing discounts.
After publication, the persisted catalog takes precedence: inspect its revision
and publish `pilotCouponId: null` through `configure_billing_catalog`. Editing only
the Worker variable no longer changes the effective offers or pilot.
A pending checkout is replaced with current campaign terms when an administrator
returns through Rally; already-open hosted pages can still complete until expiry.
For an immediate campaign cutoff, expire those Stripe Checkout Sessions as well.
Remove the landing offer card when ending the campaign. Before live activation,
use Stripe test mode/test clocks to verify two discounted monthly invoices, a
normal third invoice, card collection, tax treatment, and a non-discounted overage
invoice item. Live credentials and coupon provisioning are deployment steps.

For an automatic special, supply an offer's `couponId`; otherwise Checkout accepts
Stripe promotion codes. Disable new sales with `enabled: false`, retaining the
price mapping. For overages, add `overagePriceId` pointing to a one-time USD price
with `unit_amount_decimal: "0.0001"` cents (one micro-USD), tax behavior and product
tax code configured. Without `overageCredits`, do not use a recurring metered price: settlement creates
invoice items. Worker configuration bootstraps the catalog; after its first publication,
use Engineering MCP to change offers and promotions in the persisted catalog;
landing-page prose must be kept aligned separately.

## Changelog

### 2026-12-17 — Settle every Organization concurrently on the scheduled tick

**What changed:** `settleBillingAccounts` starts every Organization's
`settle` at once and waits for all of them, instead of awaiting each in turn.

**Why:** the sweep visits every Organization, including those that never opened
billing, and each settlement takes about five seconds of D1 reads and Stripe
calls inside its actor. Awaited one after another, the five-minute tick ran for
about four minutes on 17 December, and whenever one ran past five it overlapped
the next. The new tick's settlements then reached actors the old tick was still
settling and logged `billing_coordinator_failed billing_busy` in bursts of about
forty, roughly 280 a day; the tick also grew linearly with the number of
Organizations toward the scheduled handler's wall-time limit. Settlements share
nothing: each writes only its own Organization's rows and Stripe customer, and
the Stripe meters it reads are read-only, so the order carried no meaning.

**What to respect:** the sweep runs through `settledBatches` with
`MAX_CONCURRENT_BILLING_SETTLEMENTS` as its batch size. That constant is an open
placeholder (`Number.POSITIVE_INFINITY`, one batch of every Organization) awaiting
the team's number, per
[`adding-security-defensive-and-other-limits.md`](adding-security-defensive-and-other-limits.md):
without a bound, a large enough region exceeds Stripe's live-mode rate limit in
the same instant on every tick, so the same settlements fail with 429 each time
rather than being retried into success.

### 2026-11-16 — Keep usage delivery diagnostics in Rally

The five-minute billing sweep published pending and failed usage-hour counts as
Stripe customer metadata. Asynchronous meter reconciliation changed those counts,
so Stripe repeatedly sent `customer.updated` back to the same Organization's
billing actor. Deliveries that overlapped an active billing operation returned
`billing_busy` and Stripe retried them. The usage ledger now serves as the sole
source for current delivery diagnostics. Filtering these events at ingress would
still leave Stripe generating and delivering them. Keep volatile diagnostics out
of customer metadata because each change generates a `customer.updated` event.
The profile sync compares the Organization name explicitly so renames reach Stripe
even when billing metadata is stable. It also treats omitted metadata keys as
empty when comparing fields that Stripe unsets with an empty value. Signed customer
and subscription webhooks still reconcile payment details and subscription changes.

PR: [#1642](https://github.com/juno-ai-labs/avalon/pull/1642).

### 2026-11-12 — Keep Billing visible across permissions and loading states

Billing moved out of general Organization settings into its own child page. The
page always renders trial, subscription, plan, overage consent, credits,
weekly quota and monthly usage, including zero usage. Disabled controls explain
permissions, unavailable services and subscription constraints in tooltips.

Usage, billing status and credits load independently so a failed quota read cannot
hide the payment-details action. Credits load on opening and retain their last
balance during icon-triggered refreshes; cold reads show skeletons. Member GET
access supplies real read-only values, while all billing POSTs remain admin-only
and support sessions remain excluded. Hiding controls or showing invented defaults
would obscure what an administrator could configure, so unavailable data is stated
explicitly. Scoped query keys prevent one Organization's credits reaching another.
Overage controls distinguish checkout consent from changing an existing
subscription: only active/trialing subscriptions can change consent, and enabling
requirements never block disabling consent. Offline restrictions do not depend on
whether the quota read succeeded. Checkout is fixed to USD and has no currency
control; offers without USD support cannot be selected. Existing subscriptions
show the Stripe plan as read-only text, and refreshed billing status takes
precedence over an older usage response after a plan change.

### 2026-11-12 — Require an expiration within two years for overage credits

An omitted expiration allowed the engineering tool to issue perpetual promotional
credit. The grant contract now requires `expiresAt`, and the billing service
rejects new intents outside the future-to-two-calendar-years window before any
Stripe write. The operator can choose any date in that window; silently choosing
a default was rejected because the grant's financial terms must be explicit.
Inspection can recover a historical non-expiring grant by its original operation
ID after a lost response, without reopening the ability to create such grants.

### 2026-11-12 — Open hosted billing from the initial action

The extra prepared-link row made checkout look unresponsive and required a second
click. Checkout and portal management now use an inline link with a trailing
external arrow and open immediately when the API returns. Browser tab reservation
on the initial gesture preserves popup eligibility without pre-creating billing
sessions or changing subscription state before the user acts. Pending handoffs
are canceled when the form leaves its organization or subscription context.
The platform adapter owns the shared reservation primitive for both immediate
and deferred links; reserved tabs show a waiting message until navigation.

PR: [#1580](https://github.com/juno-ai-labs/avalon/pull/1580).

### 2026-11-12 — Automatic Grow signup trial and usage admission

New Organizations can receive two calendar months of Grow in Stripe without a
card or an operator remembering to apply an offer. A native base-subscription
trial supports this while the separate overage subscription keeps consented
usage billable. Stripe Tax needs a customer location even for a free trial, so
conversion stays scheduled for cancellation until billing details are ready;
reconciliation then enables tax without shortening the trial. Persisted award
requests and Stripe history prevent duplicate awards across outages and campaign
edits. Shared server admission stops new paid work at the recorded weekly quota
unless payment-backed overages are enabled; in-flight work and ledger delivery
remain asynchronous. MCP extensions preserve the same automatic expiry behavior.

### 2026-11-11 — Organization subscriptions and optional usage settlement

Added configurable Stripe offers, no-card trial eligibility, shared-account checkout,
portal access, verified subscription reconciliation and durable overage receipts.
The product needs group pricing and changing promotions without coupling seats to
charges. Stripe-hosted payment collection was chosen over storing payment details.
The existing ledger stays the usage authority; speculative currency conversion and
per-event charges were rejected because they would diverge from its weekly quota.
Recovery and webhook reconciliation share one path so a lost delivery cannot leave
paid customers on the wrong plan. Non-expiring ownership prevents stale writers;
per-subscription terms preserve obligations through cancellation and re-subscription.
The pilot uses a Stripe discount rather than a trial because only subscription fees
are waived: included usage stays available and opted-in overages remain billable.
Stripe history prevents repeat redemption without a second local promotion ledger;
visitor-specific marketing deadlines were removed in favor of first-paid eligibility
for every Organization while the campaign is enabled.
Free-account records and hourly usage synchronization were added so Stripe can
hold the billing record before checkout and through free usage. Hourly absolute
values were chosen over raw-event retries because Stripe only deduplicates event
identifiers for at least 24 hours. The audit ledger stays durable; reconciliation
is background work and deliberately does not gate invoice collection.
Qualification counts are recorded before lazy account creation, so departures
cannot erase earned trials and old guest join dates cannot earn new ones. Explicit
conflict handling in the qualification triggers keeps same-second membership
rejoins idempotent even inside an outer membership UPSERT. Status
reads avoid the actor writer, and paid recovery precedes settlement independently
of reporting. Customer search replaces account-wide scans; finalized terms and
expired usage revisions stop repeating work. Explicit operator plan overrides
survive paid-state reconciliation.
Per-Organization actors replace crash-stranding D1 claims; a lease timeout was
rejected because it cannot prove a slow external writer has stopped. Explicit
billable intervals preserve earlier obligations while excluding suspended gaps.
Canceled history can recover missed activation from paid invoice evidence. Free
subscriptions are archived at checkout to release currency locks, and the outbox
keeps closed Organizations eligible for usage reporting. These boundaries are
independent of the requested removal of the usage-reconciliation collection gate.
Overage credit grants use Stripe's native financial ledger, administered through
Rally's operator boundary. Broad customer invoice credits were rejected because
they also pay subscription fees. Native grants require metered subscription items,
so eligible overages use a separate monthly subscription that survives cancellation
until the delayed usage settles. Absolute hourly delivery preserves retry safety
without restoring a usage-reconciliation collection gate. Operator trial-month grants extend the base Stripe subscription's trial end,
while the separate metered subscription continues collecting overages. Absolute
trial deadlines preserve retries and remaining pilot time without another coupon
lifecycle. Trialing paid subscriptions are overage-eligible, including recovery
from their zero-dollar activation invoices; incomplete unpaid subscriptions are
still excluded. Routine billing administration now shares the actor and audit
boundary. Durable intent and provider receipts were chosen over raw Stripe proxy
tools so uncertain refunds cannot be repeated and Organization ownership stays
explicit. A revisioned commercial catalog replaces deployment-only price and
promotion changes; historical mappings remain immutable, and Portal publication
can recover independently from the D1 commit. Live price/coupon inspection makes
pricing edits possible without guessing terms. Strict MCP inputs reject unsupported
financial flags, and signed webhook ingestion uses the shared bounded reader.
Repeating discounts cannot move to a longer invoice interval; Portal keeps monthly
choices because it has no discount-validation hook. These restrictions prevent a
short pilot from waiving an annual invoice. Infrastructure and quota definitions
remain deployment-owned. Future changes must preserve pre-consent exclusion, cancellation
cutoffs and permanent charge receipts.
