# The hosted platform

The hosted platform is how Juno runs Rally for developers who do not want to
host it: accounts, API keys, prepaid credits bought with Stripe, and a small
console. It is one deployment of the open source server with Juno's adapters
in two ports. It adds no API behavior; anything it needs from the server goes
through a public port.

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `apps/platform/src/platform.ts` | `createPlatform`: the server with the `authenticate` and `usage` adapters, the console API, and the Stripe webhook. |
| `apps/platform/src/accounts.ts` | `Accounts`: every read and write of the platform's tables. |
| `apps/platform/src/money.ts` | `PURCHASE_FEE_PERCENT` (8), `splitPurchase`, micro-dollar conversion. The one place money is computed. |
| `apps/platform/src/stripe.ts` | Creating a Checkout session and verifying a webhook signature. |
| `apps/platform/src/secrets.ts` | PBKDF2 password hashes, random tokens, constant-time comparison, HMAC. |
| `apps/platform/src/config.ts` | The configuration read from `env`, and the list of secrets. |
| `apps/platform/src/worker.ts`, `src/node.ts` | Entry points for Workers and for local runs on Node. |
| `apps/platform/migrations/` | The platform's tables, applied after the store's by `pnpm --filter @rally/platform migrate`. |
| `apps/console/public/` | The landing page and console: static HTML, CSS, JavaScript and the mark, served as Workers static assets. |

## How it works

**A request to the API.** `authenticate` hashes the bearer key and, in one
query, finds the key's account and its balance. An unknown or revoked key is
a 401. A balance at or below zero is a 402 `insufficient_credits`, before any
model call. Otherwise the request runs as that account.

**A model call.** The server sends each call's provider cost to `usage.record`.
The adapter inserts a `usage` ledger row keyed by the event's id and lowers
the balance in the same statement. If the balance is then at or below zero it
answers `{refuse: "insufficient_credits"}`, and the server stops the turn the
way a budget does. The balance can go slightly below zero, by the cost of the
call that crossed it: the call already happened.

**A purchase.** The console asks `/console/api/checkout` for a Checkout
session for an amount in cents; Stripe takes the payment. Stripe then posts
`checkout.session.completed` to `/stripe/webhook`. After checking the
signature, the platform writes a `purchase` row for the gross amount and a
`fee` row for 8% of it, and raises the balance by the rest: a $100.00 purchase
credits $92.00. Both rows are keyed by the Checkout session id, so a retried
delivery credits nothing.

**The console.** One static page in plain JavaScript over `/console/api`,
with hash routes and no build step. `#/` is the public landing page (what
Rally is, a request example, pricing); `#/settings/credits`, `keys`,
`activity` and `account` are the signed-in settings area, and visiting one
signed out opens the sign-in dialog. Its layout is a nod to OpenRouter's
landing and settings pages, in Rally's own words, mark and colours. Credits
shows the balance, preset amounts with the fee worked out before you pay, and
purchases; keys creates a key in a dialog that shows it once; activity lists
recent model calls from the ledger with tokens and cost. Checkout returns to
`#/settings/credits`. The sign-in token is a random bearer kept in
`localStorage` and stored only as a hash. The page shows three states the PRD
names: no key yet, no credit (requests will return 402), and Stripe not
configured (purchases off with the reason; keys and usage still work).

## Invariants

- **The fee is taken on purchase only, never on tokens.** Usage is debited at
  provider cost. Guard: acceptance 10 in `apps/platform/test/platform.test.ts`
  checks $100.00 becomes $92.00 and a $0.25 call lowers it by $0.25.
- **Each purchase and each model call reaches the ledger once.** The ledger is
  unique on `(kind, reference)` and the balance changes only when a row is
  inserted. Guard: the redelivery step in acceptance 10.
- **A zero balance refuses before any model call.** Guard: acceptance 10
  asserts the upstream received no request; it fails when the balance check
  is removed.
- **The balance is the sum of the ledger.** Every balance change is in the
  same statement or transaction as its ledger row. Guard: acceptance 10 fails
  when the usage write is dropped.
- **A key and a console token are stored only as SHA-256 hashes**, and a key
  is shown once. Guard: by construction in `accounts.ts`; no test reads the
  table.

## Boundary

The platform owns accounts, keys, the ledger, Stripe and the console. It owns
no API behavior: the server's ports are its only door. It shares the
session store's Postgres database and connection pools (`openPostgres`) but
not its tables. It does not handle refunds, disputes or Stripe's
asynchronous payment failures; a refund is a manual ledger row of kind
`refund` for now.

## Failure modes and limits

- **Stripe not configured.** `/console/api/account` reports purchases off;
  checkout answers `503 stripe_not_configured`.
- **Stripe unreachable or refusing.** Checkout answers 502 with Stripe's own
  code (an amount under Stripe's minimum, say). The ledger is unchanged.
- **A webhook with a bad or old signature.** 400 with the reason
  (`signature_mismatch`, `signature_expired`). The tolerance is 300 seconds,
  Stripe's own default.
- **PBKDF2 iterations** are 100,000, the most Workers' Web Crypto accepts.
- **Open numbers for the team:** a minimum password length, console sign-in
  expiry (tokens last until sign-out), and a sign-up rate limit. None is set;
  each is a decision, not a detail
  ([limits](adding-security-defensive-and-other-limits.md)).

## Testing

`pnpm --filter @rally/platform test` runs the platform on Node against a
fresh database with both sets of migrations. `FakeStripe` in the test stands
in for Stripe's API; webhooks are signed with `signWebhook`, which signs the
way Stripe does. The fake OpenRouter is the server's (`FakeUpstream`). Trap:
queue a model step only for a request that will reach the model, or later
steps shift by one.

## Security and trust model

Passwords are PBKDF2-SHA256 with a random salt. Console tokens and API keys
are 32 random bytes and stored hashed. The webhook trusts only a body whose
HMAC matches the endpoint secret. The console sends its token as a bearer
header rather than a cookie, so a cross-site form cannot act as the user.

## Data model

| Table | Holds |
| --- | --- |
| `rally_accounts` | Email, password hash. |
| `rally_console_tokens` | Hashes of console sign-in tokens. |
| `rally_api_keys` | Key hash, name, last four characters, revoked time. |
| `rally_credit_ledger` | Append-only `purchase`, `fee`, `usage`, `refund`, `grant` rows in micro-dollars, unique on `(kind, reference)`. |
| `rally_balances` | The ledger's sum per account, so a request reads one row. |

## Changelog

### 2026-12-17 — Credits with an 8% purchase fee replace plans and subscriptions

The API is sold the way OpenRouter sells it: prepaid credits, debited at
provider cost, with the fee on the purchase rather than on tokens (founder
decision). Hosted customers cannot bring their own model key in this
version. The platform is built only from the server's public ports so the
open source server stays the product and the hosted platform cannot grow a
private path into it. A future change that needs a new hook adds a port
anyone can use.
