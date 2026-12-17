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
| `apps/platform/src/money.ts` | `PURCHASE_FEE_PERCENT` (8), `splitPurchase`, and the server's `costToMicro` and `microToDollars`, re-exported from `@rally/server` so the ledger and a session's usage round each call the same way. The one place the platform computes money. |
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

**One connection per request.** On Workers, the key check, the session store
and the ledger debits of one request share one database connection, by
founder decision (2026-12-17): the platform passes `postgresRequestScope` as
the server's `requestScope`, and its ports find the request's connection
with `postgresFor(env, url)`. The connection opens at the request's first
statement and is closed after the response and every piece of work the
request handed to `waitUntil`, without the response waiting. Each call had
opened its own: seven for a session turn, three before its first byte. A
console or webhook request gets one the same way. On Node the platform uses
the server's shared pool.

**A model call.** The server sends each call's provider cost to `usage.record`.
The adapter inserts a `usage` ledger row keyed by the event's id and lowers
the balance in the same statement. If the balance is then at or below zero it
answers `{refuse: "insufficient_credits"}`, and the server stops the turn the
way a budget does. The call that finished an answer, one that made no tool
call, is the exception (founder decision, 2026-12-17): the server debits it
under `waitUntil` once the answer has been sent, so its refusal stops
nothing, the answer reads `completed`, and the account's next request is
refused at authentication. The balance can go below zero, by the cost of the call that
crossed it: the call already happened. The cost is converted to micro-dollars
with the server's `costToMicro` (nearest micro-dollar, half up), the
conversion a session's usage and budget use, so a session's usage equals the
sum of its calls' ledger rows. A call the upstream reported no cost for
(`costMissing`) debits nothing; its row carries `cost_missing: true` in
`detail`, beside the server's `rally_cost_missing` log line, so it can be
found and settled. Whether to charge an estimate for such a call is a money
decision not yet made.

**How far the balance can go below zero.** The balance is checked once, when
a request is authenticated, and lowered after each model call. Nothing holds
credit for a call that has not finished. So requests that run at the same
time can each pass the check while the balance is still positive and each
spend past zero. The design accepts this overspend: each request in flight
when the balance crosses zero finishes the model call it has under way, plus
the addressing decision before it when it made one. The next model call it
would make is refused, and every request after that gets 402. Closing the
gap would need credit reserved before each call: a write before every model
call, to save at most one call per concurrent request.

**A purchase.** The console asks `/console/api/checkout` for a Checkout
session for an amount in cents; Stripe takes the payment. Stripe then posts
`checkout.session.completed` to `/stripe/webhook`. After checking the
signature, the platform writes a `purchase` row for the gross amount and a
`fee` row for 8% of it, and raises the balance by the rest: a $100.00 purchase
credits $92.00. Both rows are keyed by the Checkout session id, so a retried
delivery credits nothing. A completed session whose payment is not `paid` yet
(a bank debit, say) credits nothing; Stripe's later
`checkout.session.async_payment_succeeded` for it credits it, once. The
credit is one statement: the fee row and the balance change follow from the
purchase row's insert, so a redelivery that inserts no purchase changes
nothing. A session
in a currency other than US dollars is refused with 400 `currency_not_usd`. A
session whose account no longer exists credits nothing and answers 200, so
Stripe stops retrying a delivery no retry could fix.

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
`/console/api/account` reads the token's account, balance, keys and latest
ledger rows in one statement, each part scoped to the token's own account in
the SQL; a sign-up writes the account, its zero balance and its sign-in token
in one statement.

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
- **One account never sees or changes another's.** A console token revokes
  and lists only its own account's keys and ledger, and an API key gets 404,
  never 403, for another account's session on every route. Guard:
  `cross-account.test.ts`.
- **Each model call is debited once, for the participant it acted for, and a
  refusal stops the turn**, unless the call finished the answer, which is
  debited after it is sent. Guard: `usage.test.ts`, for a session turn and a
  stateless call.
- **A webhook credits only a paid, US-dollar session, signed within the
  tolerance, for an account that exists.** Guard: `stripe-webhook.test.ts`.
- **An MCP server on a private address is refused**, because the platform
  leaves `allowPrivateMcpAddresses` off. Guard: `private-mcp.test.ts`.

## Boundary

The platform owns accounts, keys, the ledger, Stripe and the console. It owns
no API behavior: the server's ports are its only door. It shares the
session store's Postgres database, its pools on Node and each request's one
connection on Workers (`postgresRequestScope`, `postgresFor`), but not its
tables. It does not handle refunds or disputes, and an asynchronous
payment that fails credits nothing because only a paid session is credited.
There is no refund code. A refund is written by hand, as one transaction that
inserts the `refund` row and lowers the balance by the same amount, so the
balance stays the sum of the ledger:

```sql
BEGIN;
INSERT INTO rally_credit_ledger (account_id, kind, amount_micro, reference, detail, created_at)
  VALUES ($account, 'refund', -$micro, $stripe_refund_id, '{}', $now_ms);
UPDATE rally_balances SET balance_micro = balance_micro - $micro WHERE account_id = $account;
COMMIT;
```

## Failure modes and limits

- **Stripe not configured.** `/console/api/account` reports purchases off;
  checkout answers `503 stripe_not_configured`.
- **Stripe unreachable or refusing.** Checkout answers 502 with Stripe's code
  as `stripe_<code>`, or `stripe_http_<status>` when Stripe sent none or one
  that is not code-shaped. The message is Rally's: its own words for a code
  the caller can act on (`stripe_amount_too_small`), else "Stripe refused the
  checkout (<code>)." Stripe's own message never reaches the reply or the
  log, which records `rally_stripe_error` with the status and code only. The
  ledger is unchanged.
- **A webhook with a bad or old signature.** 400 with the reason
  (`signature_mismatch`, `signature_expired`). The tolerance is 300 seconds,
  Stripe's own default.
- **A turn stopped for credits holds the queue.** Turns queued behind it wait,
  the same as at a budget, so one request makes one refused call, not one per
  queued turn. The next message after a top-up starts the oldest queued turn.
- **Known gap: a caller who leaves can cost the platform a call it never
  debits.** The server hands a departed caller's work to `ctx.waitUntil`, and
  Workers keeps that work alive at most 30 seconds after the disconnect. A
  model call still running then is cut off and never reaches `usage.record`,
  so its cost is OpenRouter's charge to Juno with no ledger row; an MCP
  receipt cut off the same way stays `started`. The team has not decided
  whether to act on it ([rally-server.md](rally-server.md#failure-modes-and-limits)).
- **An unexpected error** is answered `500 internal_error` and logged as
  `rally_unhandled_error` by the server's `logUnexpectedError`: its name and
  where it was thrown, never its message, which can hold a value from a
  request or a row.
- **PBKDF2 iterations** are 100,000, the most Workers' Web Crypto accepts.
- **Open numbers for the team:** a minimum password length, console sign-in
  expiry (tokens last until sign-out), and a sign-up rate limit. None is set;
  each is a decision, not a detail
  ([limits](adding-security-defensive-and-other-limits.md)).

## Testing

`pnpm --filter @rally/platform test` runs the platform on Node against a
fresh database with both sets of migrations. `startPlatform` in
`test/helpers.ts` serves it with `FakeStripe`, which stands in for Stripe's
API, and the server's `FakeUpstream` for OpenRouter. Webhooks are signed with
`signWebhook`, which signs the way Stripe does. The files are
`platform.test.ts` (acceptance 10 and the console), `cross-account.test.ts`,
`usage.test.ts`, `stripe-webhook.test.ts`, `stripe-checkout-errors.test.ts`,
`private-mcp.test.ts`, `platform-errors.test.ts`, `connections.test.ts` (runs
as Workers, by its user agent, and counts one connection per request and one
statement per console read, sign-up and credit) and `sign-in-timing.test.ts`. `FakeStripe.refuseNext`
answers the next Checkout request with an error.

Traps: queue a model step only for a request that will reach the model, or
later steps shift by one. The files run in parallel over one database, so
`signUp` gives each account a fresh email and a test reads only its own
account's rows. An account needs credit (`credit`) before any API request, or
the 402 answers first.

## Security and trust model

Passwords are PBKDF2-SHA256 with a random salt. A sign-in for an unknown
email verifies against `UNMATCHABLE_PASSWORD_HASH`, at the same cost, so how
long a sign-in takes does not say whether an account exists; it had returned
before hashing. Console tokens and API keys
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
anyone can use. The balance is checked once per request rather than reserved
per call, so concurrent requests can each overspend by the call they have in
flight. Reserving credit instead would put a store write before every model
call. The Worker sets `enable_request_signal`, because before the 2026-11-17
compatibility date a request's signal never fires on a disconnect and a
departed caller's turn kept starting calls the account was then charged for.
A refused checkout no longer passes Stripe's message on: with a wrong or
rotated secret key Stripe's message quotes part of that key, and any
signed-up user who pressed Buy would have seen it. A fourth review found the
platform and the server each converting dollars to micro-dollars, so the
platform now imports the server's `costToMicro`: one rounding rule for the
ledger and the session budget. A call with no reported cost is recorded on
its ledger row rather than priced, because no estimate has been decided. A
latency review counted a session turn's connections on Workers: the key
check, each store call and each debit opened its own, seven in all. The
founder chose one per request, shared through the server's `requestScope`
port so the platform keeps using only public ports. The console's overview,
a sign-up and a purchase credit were three to five round trips each and are
now one statement each, keeping each balance change in the statement of its
ledger row. The same review found a sign-in for an unknown email returning
before the password hash, so its timing told whether an account existed; it
now verifies against a hash nothing matches. The founder then chose to
debit the call that finished an answer after the answer is sent, since a
refusal could only relabel it; a turn's other calls, and the addressing
decision before an answer, are still debited before the turn goes on.
