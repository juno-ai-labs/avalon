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
| `apps/platform/src/stripe.ts` | Creating a Checkout session, with Stripe Tax, and verifying a webhook signature. |
| `apps/platform/src/email.ts` | The `email` port, its Cloudflare Email Service implementation, and the sign-in message. |
| `apps/platform/src/limits.ts` | Every limit on accounts and requests: sign-in age, sign-ups per address, sign-in mail per requester, guesses at a code, requests in flight, when a hold is abandoned, and how long a mailed link works. |
| `apps/platform/src/secrets.ts` | Random tokens, the code a link shows, constant-time comparison, HMAC. |
| `apps/platform/src/config.ts` | The configuration read from `env`, and the list of secrets. |
| `apps/platform/src/discovery.ts` | The homepage as markdown for a client that asks for it, the Link headers that point agents at the API, and the Agent Skills index. |
| `apps/platform/src/worker.ts`, `src/node.ts` | Entry points for Workers and for local runs on Node. |
| `apps/platform/migrations/` | The platform's tables, applied after the store's by `pnpm --filter @rally/platform migrate`. |
| `apps/console/public/` | The landing page and console: static HTML, CSS, JavaScript and the mark, served as Workers static assets; and the terms, privacy and refund pages. |

## How it works

**A request to the API.** `authenticate` hashes the bearer key and, in one
statement, finds the key's account and its balance and takes an in-flight
hold: a random id and its start time added to `rally_balances.holds`, only
when the balance is above zero and the account holds fewer than
`REQUESTS_IN_FLIGHT` (20, founder decision). An unknown or revoked key is a
401. A balance at or below zero is a 402 `insufficient_credits`, and a full
account a 429 `too_many_requests_in_flight`, both before any model call.
Otherwise the request runs as that account. The hold is an `UPDATE`, which
Postgres re-reads under the row's lock, so requests at once cannot all take
the last hold. It is given back when the request's scope closes, after the
response and its `waitUntil` work, on the request's own connection: one more
statement, off the response's path. A hold whose isolate died first is never
given back, so a hold older than `HOLD_ABANDONED_MS` (30 seconds, founder
decision) counts as gone. A request still running past 30 seconds, such as a
long streamed turn, stops counting toward the 20: the cap bounds requests
younger than that.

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
under `waitUntil` once the answer has been sent, so its refusal comes too
late for the answer, which reads `completed`, and for the queued turn the
session was handed to. That turn runs, and the queue behind it is held at its
end. The account's next request is refused at authentication. The balance can go below zero, by the cost of the call that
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
the addressing decision before it when it made one. Two things add to this.
When the call that crossed zero finished an answer, the next queued turn still
runs, until its first call that asks for a tool or its end. After a cancel in a
session with no budget, the cut call finishes behind the next turn's, so one
request can have two calls under way; a second cancel waits for the first cut
call to be counted. After that the request's queue is held, and every later
request gets 402. Closing the gap would need credit reserved before each call:
a write before every model call, to save a call or two per concurrent request.

**A purchase.** The console asks `/console/api/checkout` for a Checkout
session for an amount in cents; Stripe takes the payment. Stripe then posts
`checkout.session.completed` to `/stripe/webhook`. After checking the
signature, the platform writes a `purchase` row for the gross amount and a
`fee` row for 8% of it, and raises the balance by the rest: a $100.00 purchase
credits $92.00. Checkout runs with Stripe Tax (`automatic_tax`), the price
marked tax-exclusive, so the buyer pays tax on top and the platform credits
`amount_subtotal`, the price before tax; tax is not Juno's to credit. Buying
needs a confirmed email, which every console sign-in has. The purchase row keeps the
payment intent, what was charged with tax (`total_cents`) and the net credit
(`net_micro`), which a refund or dispute takes back from. Both rows are keyed by the Checkout session id, so a retried
delivery credits nothing. A completed session whose payment is not `paid` yet
(a bank debit, say) credits nothing; Stripe's later
`checkout.session.async_payment_succeeded` for it credits it, once. The
credit is one statement: the fee row and the balance change follow from the
purchase row's insert, so a redelivery that inserts no purchase changes
nothing. A session
in a currency other than US dollars is refused with 400 `currency_not_usd`. A
session whose account no longer exists credits nothing and answers 200, so
Stripe stops retrying a delivery no retry could fix.

**A refund or a dispute.** `charge.refunded` carries the charge's running
refunded total, tax included. The platform takes back the purchase's net
credit times the share of the charge refunded so far, less what earlier
refunds of that charge took, as a `refund` row keyed by the charge and that
total: a $100 purchase with $8 tax, refunded $54, takes back $46. The buyer
gets back that share of everything paid, fee and tax included; Juno bears
Stripe's processing fee, which Stripe does not return. It is a transaction
that locks the account's balance row before it sums the charge's earlier
refunds, so two refunds delivered at once count each other.
`charge.dispute.created` takes back the disputed share the same way, as a
`dispute` row keyed by the dispute; `charge.dispute.closed` with status
`won` gives exactly that back as `dispute_won`, once. A lost dispute keeps
its debit. Either can leave the balance below zero, and the account is then
refused with 402 like any other. A refund or dispute of a payment that bought
no credit, and a won dispute that was never recorded, writes nothing, answers
200 and logs `rally_stripe_unmatched` with the event type and Stripe's ids.
Stripe does not promise order, so the line also catches one that arrived
before the purchase or dispute it follows (Rally was down when the payment
went through and Stripe was still retrying); the team corrects that account
by hand. A redelivered event that already applied logs nothing.

**Signing in.** There are no passwords, and signing up and signing in are one
flow. `POST /console/api/sign-in` takes an email and answers a random request
secret, which the browser keeps in `localStorage` and sends when it asks again,
so the link in any of its mails to that address works there; the email gets a
link. What opening the link does depends on where it is opened:

- **In the browser that asked**, `POST /console/api/sign-in/open` gets the
  link with that browser's request secret and answers a console token.
- **Anywhere else**, the same call answers `{"elsewhere": true}` and writes
  nothing. The page offers **Show my code**, which calls
  `POST /console/api/sign-in/show-code` for a six-digit code. The person types
  it into the browser that asked, which sends it with its request secret to
  `POST /console/api/sign-in/code` and gets the token.

`/open` and `/code` answer `{"token", "created"}`. A dead link is 400
`link_invalid`, a wrong code `code_wrong`, and a sign-in with no guesses or
time left `sign_in_ended`. A lost answer to a finished sign-in cannot be
repeated; the person asks for a new link.

So a console token goes only to whoever holds the request secret, and only once
someone who reads the mailbox has opened the link. `/code` accepts no code
until a person has asked to see it: a mail scanner loads the page, and that
alone must not start the code working. The code is worked out from the link
(`codeFor`), so asking to see it twice shows the same one. A secret covers every
link a browser asked for to one email, because people ask twice and then open
the first mail. Asked for a different email, `/sign-in` answers a new secret,
so a secret someone planted in a shared browser cannot sign it in to their
account. An agent signs up the same way: its person opens the link and passes
on the code.

Finishing a sign-in is one statement (`finishSignIn`). A `rally_sign_ins` row
lasts until the first request after its hour is up deletes it. **Sign out**
ends one console sign-in; **Sign out everywhere**
(`POST /console/api/logout/everywhere`) ends all of the account's, and any
under way for its email.

Accounts made before 2026-12-22 had passwords and could have an unconfirmed
email. A console token of an unconfirmed account no longer works. When the
owner of its email first signs in, the account's API keys are revoked and its
old sign-ins deleted: someone may have signed up with an address they did not
own and made them. Confirmed accounts keep both.

**Email.** The link carries its token in the URL fragment
(`#/sign-in?token=`), so it never reaches a server log, and starts with the
configured `CONSOLE_URL`, never the request's host, so a forged `Host` cannot
send it elsewhere. A send runs under `waitUntil` after the response; a failed
one is logged as `rally_email_failed` with the provider's code only. On Workers
the `email` port is Cloudflare Email Service's `send_email` binding (`EMAIL`),
with `EMAIL_FROM` and `CONSOLE_URL`; without them nobody can sign in and
`/sign-in` answers 503 `email_not_configured`. On Node the mail is printed to
the server's output.

**Limits on sign-ins.** All are founder decisions. A console sign-in ends
`CONSOLE_SIGN_IN_MS` (30 days) after it began, and a link and its code
`EMAIL_LINK_MS` (one hour) after they were asked for. A sign-in takes at most
`CODE_GUESSES` (5) codes, counted by the update that checks each, then ends.
Two limits are counted per hour by client address, which is Cloudflare's
`CF-Connecting-IP`, and a caller cannot set that on Workers:

- `SIGN_IN_EMAILS_PER_REQUESTER` (5) sign-in emails to one email from one
  client address, over which the answer is 429 `too_many_sign_in_emails`.
- `SIGNUPS_PER_ADDRESS` (5) sign-ins to emails with no account from one client
  address, over which it is 429 `too_many_signups`. An address that has used
  these up can tell an email with an account from one without, by which is
  refused; before that the answers are alike.

Each is a row in `rally_signup_windows` holding a SHA-256 and the times of
recent requests, taken with an upsert whose condition Postgres re-reads under
the row's lock, so requests at once cannot all pass (`windowSlot`), and deleted
by the first request after nothing in it counts. An IPv6 address is counted by
its /64, so someone with a wider block has that many more. A refused sign-up
does not count as mail. With no address (Node behind no Cloudflare proxy) both
are skipped. Console bodies must be sent as `application/json`, or another
site's page could have its visitors ask for mail.

**Setting it up.** In Stripe: turn on Stripe Tax (an origin address and the
registrations where Juno collects), and point a webhook endpoint at
`/stripe/webhook` with the events `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `charge.refunded`,
`charge.dispute.created` and `charge.dispute.closed`. In Cloudflare:
`rallywith.ai` is onboarded to Email Service, and `wrangler.jsonc` sends from
`noreply@rallywith.ai`, locks the binding to that sender, and serves the
console and API at `https://rallywith.ai`, placed in AWS us-west-2 beside the
PlanetScale database. Set the Worker's secrets once with `wrangler secret
put`.

**Deploying.** `.github/workflows/deploy-platform.yml` deploys on a merge to
`main` that changes the platform, the console, the server or the contracts,
and on demand. It runs the pull request checks on the merged commit, writes
the Hyperdrive id into `wrangler.jsonc` from a secret (the repository is
public), applies both sets of migrations over the direct connection string,
deploys, and fails unless `/health` answers. One deploy runs at a time and
none is cancelled partway, since a run stopped between migrating and
deploying would leave the schema ahead of the code. Its four secrets live in
the `production` environment; the workflow's header lists them and the
Cloudflare token's permissions.

**The console.** One static page in plain JavaScript over `/console/api`,
with no build step. `/` is the public landing page (what
Rally is, a request example, pricing); `/settings/credits`, `keys`,
`activity` and `account` are the signed-in settings area, and visiting one
signed out opens the sign-in dialog. Its layout is a nod to OpenRouter's
landing and settings pages, in Rally's own words, mark and colours. Credits
shows the balance, preset amounts with the fee worked out before you pay, and
purchases; keys creates a key in a dialog that shows it once; activity lists
the ledger's model calls, 50 to a page, with tokens and cost, or "Not reported"
for a call with `cost_missing` that debited nothing. It filters by model, kind,
key and day, orders by time, tokens or cost, and totals every call that
matches; the address bar's query holds all of that, with days in the browser's
time zone. Every open of a
settings page, and every return to its browser tab, reads the account again;
the last numbers stay up until the new ones arrive, and a notice appears if
that read fails. Checkout returns to
`/settings/credits`. The platform serves the one page for every
`/settings/` address, and an old `#/settings/<tab>` link moves to its new
address. The sign-in token is a random bearer kept in
`localStorage` and stored only as a hash. The page shows three states the PRD
names: no key yet, no credit (requests will return 402), and Stripe not
configured (purchases off with the reason; keys and usage still work). The
sign-in dialog has four steps: ask for a link, wait for it with a field for
the code, and, where a link opens in another browser, show the code. Opening a
link clears its token from the address bar, and a tab left waiting follows
when another tab of its browser signs in. A new account lands on credits. The
terms, privacy and refund
policies are three static pages beside it (`terms.html`, `privacy.html`,
`refunds.html`), linked from the footer and the sign-in dialog. Purchases
are final, under Delaware law; the text needs legal review before launch.
`/console/api/account` reads the token's account, balance, keys, and every
payment row of the ledger in one statement, each part scoped to the token's own
account in the SQL. `/console/api/activity` answers one page of model calls,
also in one statement; `activityParams` in `platform.ts` lists its filters and
orders. A page past the end answers the last one.

**The documentation site.** The platform serves `/docs/` from its own assets.
The console links to it from every header and footer, and its two self-host
buttons open the self-hosting section. [docs-site.md](docs-site.md) owns it.

**For agents and AI search.** A person's agent can find Rally, sign up, buy
credit and call it with no page rendered, so the site is written to be read
by one. `robots.txt` allows every crawler and states Content Signals
(`search=yes, ai-input=yes, ai-train=yes`); `sitemap.xml` lists the public
pages; `llms.txt` summarizes Rally, its pricing and the sign-up steps over
HTTP. A request for `/` that prefers `text/markdown` to `text/html` gets
`llms.txt`, with `Vary: accept`, and every answer for `/` carries Link
headers to the API catalog, the OpenAPI document and the markdown. The
landing page holds the same facts as JSON-LD (`SoftwareApplication` and a
`FAQPage`) and as a visible FAQ, and renders its request example without
JavaScript. `/.well-known/agent-skills/index.json` lists the skills under
`/agent-skills/`, each with a SHA-256 of the file as served. The server's
`/openapi.json` and `/.well-known/api-catalog` answer on the platform's host
too. A 402 names the page where the owner buys credit, so an agent that meets
one knows what to tell its person.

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
  and lists only its own account's keys, ledger and activity, and an API key gets 404,
  never 403, for another account's session on every route. Guard:
  `cross-account.test.ts` and `activity.test.ts`.
- **Each model call is debited once, for the participant it acted for, and a
  refusal stops the turn**, unless the call finished the answer, which is
  debited after it is sent. Guard: `usage.test.ts`, for a session turn and a
  stateless call.
- **A webhook credits only a paid, US-dollar session, signed within the
  tolerance, for an account that exists.** Guard: `stripe-webhook.test.ts`.
- **A console token goes only to the browser that asked, once per link, within
  the hour, and only after someone asked the link for its code.** Guard: `sign-in.test.ts`.
- **An owner can end every console sign-in of their account, those under way
  included.** Guard:
  `sign-in.test.ts`.
- **A mailed link starts with `CONSOLE_URL`.** Guard: `linkToken` in
  `test/helpers.ts`, which every sign-in in the tests goes through.
- **A sign-in takes at most 5 codes, tried at once included.** Guard:
  `sign-in.test.ts`, which holds the row until every guess waits on it.
- **Only a confirmed email has a console sign-in, so only one buys credits.**
  Guard: `sign-in.test.ts`, with an account as the password platform left it.
- **Requests at once never take more than the holds left, and each hold is
  given back.** Guard: `limits.test.ts`, which stages the race behind a lock
  on the balance row and fails when the hold check reads a stale count.
- **At most 5 sign-ups an hour from one address, and 5 sign-in emails an hour
  to one email from one address, sent at once included.**
  Guard: `limits.test.ts`.
- **A refund or dispute takes back the net credit in proportion, once, and
  two refunds at once count each other.** Guard: `stripe-refunds.test.ts`,
  which stages the race and fails without the balance-row lock.
- **Credit is the price before tax.** Guard: `stripe-refunds.test.ts`.
- **An MCP server on a private address is refused**, because the platform
  leaves `allowPrivateMcpAddresses` off. Guard: `private-mcp.test.ts`.

## Boundary

The platform owns accounts, keys, the ledger, Stripe and the console. It owns
no API behavior: the server's ports are its only door. It shares the
session store's Postgres database, its pools on Node and each request's one
connection on Workers (`postgresRequestScope`, `postgresFor`), but not its
tables. An asynchronous payment that fails credits nothing, because only a
paid session is credited. A credit Juno grants by hand is one transaction
that inserts a `grant` row and raises the balance by the same amount, so the
balance stays the sum of the ledger. Fraud screening is Stripe Radar's, in
Stripe's dashboard; the platform adds none.

The hosted database is PlanetScale Postgres, reached through Hyperdrive.
Hyperdrive pools in transaction mode, so the store's `SELECT ... FOR UPDATE`
transactions work and session-level advisory locks and `LISTEN/NOTIFY` do not.
Its query cache is off, because writes do not clear it and a cached session
load could return a stale lease. It takes the direct connection string, not
the provider's own pooler, which would pool twice. It limits a statement to 60
seconds and closes idle connections after 10 minutes.

## Failure modes and limits

- **Stripe not configured.** `/console/api/account` reports purchases off;
  checkout answers `503 stripe_not_configured`.
- **Email not configured.** Nobody can sign in to the console; `/sign-in`
  answers `503 email_not_configured`. API keys still work.
- **Email Service down.** `/sign-in` still answers 201 and the console says to
  check the inbox; only `rally_email_failed` in the log shows it. Nobody signs
  in until mail flows, which is the cost of having no password. Console
  sign-ins already made last their 30 days.
- **A send that fails** is logged as `rally_email_failed` with its code; the
  console's "Send another link" tries again.
- **Abandoned holds.** A request whose isolate dies before its scope closes
  (a deploy, a crash) keeps its hold for 30 seconds, until the next request
  that takes a hold drops it.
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
  the same as at a budget, so one request does not go on to a refused call for
  each. A turn that finished its answer hears of it too late to hold the queue,
  so the turn after it does (`Carried` in `sessions/turn.ts`). Guard:
  `test/usage.test.ts`. The next message after a top-up starts the oldest queued turn.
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

## Testing

`pnpm --filter @rally/platform test` runs the platform on Node against a
fresh database with both sets of migrations. `startPlatform` in
`test/helpers.ts` serves it with `FakeStripe`, which stands in for Stripe's
API, and the server's `FakeUpstream` for OpenRouter. Webhooks are signed with
`signWebhook`, which signs the way Stripe does. The files are
`platform.test.ts` (acceptance 10 and the console), `cross-account.test.ts`,
`usage.test.ts`, `activity.test.ts`, `stripe-webhook.test.ts`, `stripe-checkout-errors.test.ts`,
`private-mcp.test.ts`, `platform-errors.test.ts`, `connections.test.ts` (runs
as Workers, by its user agent, and counts one connection per request and one
statement per console read, sign-in step and credit), `sign-in.test.ts`,
`limits.test.ts`, `stripe-refunds.test.ts`, `discovery.test.ts` (the console's
static files) and `after-passwords.test.ts` (which accounts migration 0003
signs out).
`FakeStripe.refuseNext` answers the next Checkout request with an error.
`FakeEmail` stands in for Cloudflare Email Service and keeps each message;
`linkToken` reads a link's token from one. `ask` starts a sign-in, `signIn`
finishes one in the same browser, and `signUp` adds a key. The race
tests hold a row or table locked from the test's own connection until the
requests wait on it.

Traps: queue a model step only for a request that will reach the model, or
later steps shift by one. The files share one database and run one after
another, because a test that moves its clock on an hour deletes every sign-in
older than that. `signUp` gives each account a fresh email and a test reads only its own
account's rows. An account needs credit (`credit`) before any API request, or
the 402 answers first.

## Security and trust model

There are no passwords: whoever reads the mailbox owns the account. Console
tokens, API keys, sign-in links and request secrets are 32 random bytes and
stored hashed. A sign-in needs both the mailbox and the browser that asked, and
nobody can be signed in to someone else's account by being sent a link. Someone
who asks for a sign-in to another person's email holds the browser's half, so
three things would let them in: getting the link itself, getting its owner to
read out the code, or guessing the code once its owner has pressed **Show my
code**, 5 guesses in 1,000,000 for each link they do that for. The number of
links is not bounded across client addresses, which is why loading the page
must not start a code working. The page and the email both say to give no one
a code you did not ask for. A code
is stored as it is, since it works only beside the request secret. The webhook trusts only a body whose
HMAC matches the endpoint secret. The console sends its token as a bearer
header rather than a cookie, so a cross-site form cannot act as the user.
A client address is kept only as a hash.

## Data model

| Table | Holds |
| --- | --- |
| `rally_accounts` | Email and when it was confirmed. `password_hash` is unused since 2026-12-22. |
| `rally_console_tokens` | Hashes of console sign-in tokens, with when each began. |
| `rally_sign_ins` | Sign-ins asked for: the email, hashes of the request secret and link, the code once shown, guesses, when used. |
| `rally_signup_windows` | The times of recent requests by a hash: of a client address for sign-ups, of a client address and email for sign-in mail. |
| `rally_api_keys` | Key hash, name, last four characters, revoked time. |
| `rally_credit_ledger` | Append-only `purchase`, `fee`, `usage`, `refund`, `dispute`, `dispute_won`, `grant` rows in micro-dollars, unique on `(kind, reference)`. |
| `rally_balances` | The ledger's sum per account, so a request reads one row, and the account's in-flight holds. |

## Changelog

### 2026-12-23 — The account answer holds no model calls

**What changed:** `/console/api/account` answers only the payment rows of the
ledger. It also held the latest 50 model calls.

**Why:** The Activity page reads `/console/api/activity`, so every open of a
settings page fetched 50 rows that nothing showed.

**Consequences:** The founder chose not to wait for tabs opened before the
Activity deploy to close. One still open says "Nothing yet" on Activity until
it is reloaded.

### 2026-12-23 — Activity pages, filters and orders every model call

**What changed:** `/console/api/activity` answers one page of an account's
model calls, filtered and ordered, with the count and total of all that match.
The console's Activity page reads it.

**Why:** Activity showed the latest 50 calls and nothing older, so an owner
could not see what a model, a key or a week had cost.

**Considered and rejected:** A cursor in place of a page number. The count and
total read every matching row anyway, so it would save no work, and each order
would need its own cursor. The cost is that a call made while someone pages
moves the later rows down by one.

**Consequences:** Each read goes through all of the account's model calls. If
that becomes slow for a large account, the count, total and model list are what
to give up first; an index alone does not help while they are there.
`/console/api/account` still answers the latest 50 calls, which this console no
longer reads, so that a tab opened before the deploy still works. Once those tabs
are gone, a day or so after the deploy, take them out with `RECENT_USAGE_ROWS`.

Shipped in [#1780](https://github.com/juno-ai-labs/avalon/pull/1780).

### 2026-12-22 — The console's pages have paths

**What changed:** The settings pages moved from `#/settings/<tab>` to
`/settings/<tab>`. The platform answers every `/settings/` address with the
console's one page, whose script shows the tab the path names.

**Why:** The founder asked for addresses without the `#`. It was there only
because static files could not answer a path with no file behind it.

**Considered and rejected:** Workers assets' single-page mode, which answers
every unknown address with the page and a 200, so a mistyped one would no
longer be a 404.

**Consequences:** Old `#/settings/<tab>` links are in sent 402 answers and
bookmarks, so `route()` still opens them.

Shipped in [#1771](https://github.com/juno-ai-labs/avalon/pull/1771).

### 2026-12-22 — The console always lists every payment

**What changed:** `/console/api/account` answers every ledger row that is not
`usage`, plus the latest 50 that are. It used to answer the latest 50 of any
kind. Migration 0004 adds a partial index over the payment rows.

**Why:** Each model call writes a ledger row, so about 50 calls pushed a
purchase out of the answer and Credits said "No purchases yet" to someone who
had paid.

**Considered and rejected:** A higher row count, which only delays the same
failure. A second endpoint or a second field for payments: `ledger` keeps its
shape, so a console tab opened before the deploy still works.

**Consequences:** A new ledger kind counts as a payment here unless the query
says otherwise, and Credits shows it only once `PAYMENTS` in `console.js` names
it. One written per call must be limited as `usage` is, or it makes the answer
grow without end.

Shipped in [#1766](https://github.com/juno-ai-labs/avalon/pull/1766).

### 2026-12-22 — What passwords left behind is cleared

**What changed:** The Worker no longer writes `password_hash`. Migration 0003
drops `verify_mailed_at`, `reset_mailed_at` and `rally_email_links`. It also
ends every sign-in and key of an account made with a password and confirmed in
the ten minutes from the deploy that removed passwords. Its owner signs in again.

**Why:** Nothing read those columns and that table any more. A sign-in or key
being written by the Worker with passwords, just as an email's owner first
signed in, would have outlived the step that ends them, and left whoever signed
up with that email inside the owner's account.

**Considered and rejected:** The rule the entry below gives, everything made
within a minute of a confirmation around the deploy, except the sign-in made
exactly then. It matches a new person who signs up by link and makes a key at
once, misses keys a leftover sign-in made later, and cannot tell the owner's
sign-in from another made in the same millisecond.
Dropping `password_hash` now: the Worker serving while the migration runs still
writes it, so every sign-in would fail until the new one is live.

**Consequences:** Once this has deployed, the next migration drops
`password_hash`, and no code needs to change for it.

Shipped in [#1761](https://github.com/juno-ai-labs/avalon/pull/1761).

### 2026-12-22 — Mailed links replace passwords

**What changed:** The console signs people up and in with a mailed link and no
password. Opened in the browser that asked, the link signs in. Opened in any
other, it offers a six-digit code to type into the one that asked. An account is
made when its first link is finished. This reverses the 12-character password,
the confirm and reset emails and the 20 minute gap between them, all founder
decisions recorded in the 2026-12-17 entry. In their place are 5 sign-in emails
an hour per email and client address, and 5 codes per sign-in (founder
decisions).

**Why:** Passwords needed four flows (sign up, sign in, confirm, reset), and an
account, with keys, could exist before anyone showed they owned its email. One
mailed link does all four jobs and proves the email first.

**Considered and rejected:** A link that signs in wherever it is opened: a
person who asks on a laptop and reads mail on a phone is signed in on the wrong
one, and the link alone would be enough to get in. Keeping the 20 minute gap:
mail is now the only way in, so one lost email would be a 20 minute wait. A cap
on the mailbox alone: anyone who knows an address could use it up and lock its
owner out. Showing the code as soon as the page loads: a mail scanner that runs
the page would start a code working for every link a stranger asks for.

**Consequences:** `/open` must never answer a token without the request secret
of the browser that asked, and `/code` must never accept a code before a person
asked to see it; either would let half a sign-in through. Both counts stay in the
statement that checks them. A mail outage stops new sign-ins. An account left
with an unconfirmed email is signed out until its owner opens a link. "Sign out
everywhere" exists because a password reset used to end every sign-in and
nothing else did. Migration 0002 only adds, because the Worker before it still
serves while it runs.

Dropping what is left takes two more deploys. The first ships a Worker that no
longer writes `password_hash`, with a migration that drops `verify_mailed_at`,
`reset_mailed_at` and `rally_email_links`. The second drops `password_hash`;
done sooner, it fails every sign-in until the new Worker serves. The first
migration should also clean up after the Worker before this one, whose writes
could land while an owner was first signing in: for accounts confirmed around
this deploy, delete console tokens and revoke keys created within a minute of
`email_verified_at`, except the token created exactly then, which is the
owner's.

Shipped in [#1758](https://github.com/juno-ai-labs/avalon/pull/1758).

### 2026-12-17 — Prepaid credits with an 8% purchase fee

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

Before opening the platform to the public the founder chose the launch
blockers' answers: Cloudflare Email Service for mail, a confirmed email to
buy (a card thief then needs an inbox too), a 12-character password, a
30-day sign-in, 5 sign-ups per address an hour, 20 requests in flight per
account, Stripe Tax in Checkout, refunds and disputes from the webhook
rather than by hand, and still charging nothing for a call with no reported
cost. Both counted limits are one atomic statement, an update or upsert
Postgres re-reads under the row's lock, because a read-then-write let
requests sent at once all pass, and the key check stays one statement before
the model call. The in-flight hold is given back in the request scope's
close rather than by a timer, since nothing runs between requests. A refund
is keyed by the charge's running refunded total because Stripe's
`charge.refunded` no longer lists the refunds themselves, and it takes back
net of the fee in proportion to the charge, tax included, so a partial
refund never takes back more than was credited. Mailed links take their
origin from configuration because a reset link built from a request's
`Host` can be pointed at an attacker's site. The founder set a hold to
count as abandoned after 30 seconds, so a crashed request cannot lock an
account out, at the cost of a request older than that no longer counting
toward the cap, and a mailed link to work for an hour. Anything
changing this must keep both limits atomic and the key check one statement.
Deploys moved from a hand-run `wrangler deploy` to a workflow on merge, with
migrations applied before the new Worker, because migrations only add and
the running Worker keeps working against the new schema; a workflow that
deployed first would serve code ahead of its tables.
A refund or dispute that matches nothing is logged rather than stored and
applied later, because Stripe delivers out of order only when a retry is
involved and storing events to replay is a larger design than that case
warrants; answering an error so Stripe retries was rejected because it would
retry, and in time disable the endpoint for, charges that are not Rally's.
Mail to one account is spaced by `EMAIL_GAP_MS`, because without it anyone
who knows an address could fill its mailbox with reset mail from Juno's
domain. The gap is claimed by updating the account row rather than by
counting recent links, because a count read in one statement and a send in
the next let requests at once each mail a link. The platform's schema is one
migration while nothing is deployed; the first change after a deploy adds a
new file.
The site serves the same facts to agents as to people (`llms.txt`, markdown
for `/`, an Agent Skills index, JSON-LD) because a person's agent is a way
Rally gets found and adopted, and an agent reads markup, not a rendered page.
The markdown is the hand-written `llms.txt` rather than HTML converted on the
fly, so it costs nothing per request and says what an agent needs.
