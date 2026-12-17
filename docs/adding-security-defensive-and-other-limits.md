# Adding security, defensive, and other limits

Read this before adding any limit to Rally: a maximum payload size, an item or
depth cap, a retry ceiling, a concurrency cap, a timeout, a cooldown, a page
size, a threshold. [What this covers](#what-this-covers) sorts them into four
kinds and says who picks each one's number. Most of this document is about the
kind nobody has picked yet: the bound whose job is to stop something.

For that kind the rule is: **you define the limit, and you do not pick its
number.**

The number decides which abuse we accept, which cost we pay, and which real
user gets cut off on a bad day. Rally has no load history, no metrics stack,
and no capacity model to appeal to ([`AGENTS.md`](../AGENTS.md#where-we-are)).
A number invented by whoever wrote the guard is a guess that outlives its
author and is later defended as though someone decided it. So this change owes
the *mechanism*: named, wired, enforced, tested, and one edit away from real.

## The rule

For a security or defensive limit (the first row of the table below):

1. **Justify it, or do not add it.** See
   [Premature limits are not preferred](#premature-limits-are-not-preferred).
2. **Define the limit fully**: its name, its one definition site, where it is
   enforced, and what a caller sees when it trips.
3. **Set it to the open value**, the value at which the guard changes nothing,
   and leave it there for the whole change.
4. **Hand every limit you opened back to the team** in the report at the end of
   the change, with the arithmetic they need to choose a number.

A real number reaches the branch in exactly three ways:

- the person asking for the work named it;
- you asked for it and were answered (see
  [When to ask before you finish](#when-to-ask-before-you-finish));
- it is copied from a published platform or protocol limit, with the source in
  a comment beside it. That is not your choice, so it is not a guess.

## What this covers

Sort the number before you write it. Only the first row is this document's
subject; the other three already have an owner.

| Kind of number | Example in the tree | Who picks it |
| --- | --- | --- |
| **Defensive or security limit**: contains what a caller, a provider, or a runaway loop could otherwise do | `REQUESTS_IN_FLIGHT` in `apps/platform/src/limits.ts`, set by the founder; `HOLD_ABANDONED_MS` beside it, still open | The team. Open placeholder until they name it, this document. |
| **Product limit**: part of what the product *means*, named in a PRD or set by a founder | `PURCHASE_FEE_PERCENT` in `apps/platform/src/money.ts`; `FUNCTION_RESULT_WAIT_MS` in `packages/server/src/sessions/events.ts` | The product contract. Set it, and cite where it was decided. |
| **Platform or protocol limit**: published by Cloudflare, a provider, or a spec | `SIGNATURE_TOLERANCE_SECONDS` in `apps/platform/src/stripe.ts`, Stripe's own default | The platform. Copy it with a citation. |
| **Not a limit at all**: a display choice, an authorization check, an allowlist entry | `RECENT_LEDGER_ROWS` in `apps/platform/src/platform.ts`, which only sets how many rows the console shows | Not this document. |

**A security control that is not a number is never left open.** Do not write a
disabled check, an empty allowlist that means "allow", a permissive default, or
a `TODO` where a permission belongs. The open value in this document is inert
*because it keeps the behavior that already ships*; a disabled check is a hole
that did not exist before. If you cannot decide one, ask before writing the
code.

When a number both shapes the product and defends it, it is a product limit:
the PRD wins, you set it, and the comment says it does both jobs.

## Premature limits are not preferred

**The default answer to "should there be a limit here?" is no.** A limit is a
branch to maintain, a rejection to surface, a test to keep honest, and a number
that outlives everyone who understood it. Its usual failure is not letting an
attacker through; it is cutting off a real user, on a day nobody was watching,
for a threat that never came.

Add one only when you can write down all four of these, in the constant's
comment and in the pull request:

- **What goes wrong without it**, as cause and effect: a caller sends X and the
  result is Y. A Worker out of memory, a turn that never ends, a bill that
  scales with somebody else's input. Not "unbounded input is bad".
- **Who can cause it**: an outside caller, an upstream or MCP response, the
  model's own output, or only our own code. **If only our own code can reach
  it, a limit is usually the wrong tool**: fix the code or write a test.
- **Why nothing already stops it**: name the bound you checked and found
  wanting, such as the platform's request and memory limits, the upstream's
  own limits, or a cap earlier in the same path. Most candidate limits die
  here. One look at the file the candidate names usually settles it.
- **What the trip looks like, and why it beats the alternative.** A guard that
  turns a rare slow request into a routine visible error has made the product
  worse.

If those four do not come easily, do not add the constant. "Defense in depth",
"just in case", and "a reviewer might ask" are not reasons. **An open
placeholder is not a way around this bar**: it still lands on the handover
report and spends someone's attention.

Where the bar is plainly met, add the guard, open it, and report it: anything
sized by outside input and held in memory, any loop with a model or a provider
inside it, anything that spends money per iteration, anything that fans out per
caller.

## The open value

The open value is **the value at which the code behaves exactly as if the guard
were not there**. Derive it at the enforcement site, not from the constant's
name.

| Shape of the limit | Open value |
| --- | --- |
| Upper bound: max bytes, items, depth, retries, concurrency | `Number.POSITIVE_INFINITY` |
| Lower bound: a floor a value must stay above | `Number.NEGATIVE_INFINITY` |
| A required minimum before an action is allowed | `0` |
| A wait: cooldown, debounce, backoff floor, minimum interval | `0` |
| A timeout or deadline | `Number.POSITIVE_INFINITY`, behind a finiteness check (see [Make the open value inert](#make-the-open-value-inert)) |

An open retry cap is `+Infinity`, never `0`. Zero retries is a strict limit
with an innocent-looking value.

If no value makes the guard inert (a bucket count, a fan-out width, anything
where every value is a real decision), it is not a limit in this sense. Ask for
it before you write the code.

## Make the open value inert

`Number.POSITIVE_INFINITY` is only harmless where it is compared. These sites
are inert: `>` and `<`, `Math.min`, `Array.prototype.slice`, and zod's `.max()`
on a string or array.

These are not, and each ships a limit *tighter* than none:

- **Timers.** `setTimeout(fn, Number.POSITIVE_INFINITY)` does not wait forever.
  Node clamps it to `1` ms and warns `TimeoutOverflowWarning`; workerd gives no
  better promise. The same goes for `AbortSignal.timeout`.
- **SQL.** A non-finite value bound into `LIMIT $1` fails or is coerced.
- **Anything serialized.** `JSON.stringify({ a: Infinity })` is `{"a":null}`. An
  open limit must never reach a Postgres row, a response body, a Wrangler
  variable, or a client. **Placeholders live in TypeScript source only.**

At a site that is not inert, skip enforcement while the limit is open:

```ts
if (Number.isFinite(MAX_TURN_WALL_CLOCK_MS)) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(MAX_TURN_WALL_CLOCK_MS)]);
}
```

Never use a large finite stand-in (`2 ** 31 - 1`, "a day is basically
forever"). It is still a number you picked, and it will later be read as one
somebody decided.

## Writing the placeholder

One constant holds the number, and enforcement receives it as an argument, so a
test can pass a finite limit and prove the trip while the shipped value is
still open. The tree already has the shape for a lease:
`options.leaseMs ?? DEFAULT_LEASE_MS` in `packages/server/src/store/postgres.ts`
is one number with a documented override.

The constant below is **illustrative and not in the tree**. Copy the shape, not
the claim: a `Without it:` line is true only once you have checked.

```ts
/**
 * LIMIT UNSET: open, enforcing nothing. Awaiting a value from the team; see
 * docs/adding-security-defensive-and-other-limits.md.
 *
 * Bounds: bytes of one MCP tool result held in memory before the model reads it.
 * Without it: an MCP server that returns a 200 MB result fills the Worker's
 *   memory and fails the turn. Checked 2026-12-17: `McpClient` in
 *   packages/server/src/sessions/mcp.ts reads the body with `response.json()`
 *   and no size bound, and nothing before it refuses the response.
 * Direction: upper bound; the open value is +Infinity.
 * Trips: the call is answered with a refusal the model reads, and the turn
 *   continues.
 * Derive from: the Worker's published memory limit against how many results
 *   one turn holds; arithmetic, not a benchmark nobody here can run.
 */
export const MAX_MCP_RESULT_BYTES = Number.POSITIVE_INFINITY;
```

- **`LIMIT UNSET` is a literal marker**, spelled exactly so. The `rg` in
  [the handover report](#the-handover-report) finds it; a paraphrase is
  invisible.
- **Write `Number.POSITIVE_INFINITY`, not `Infinity`.** It greps, and it reads
  as deliberate.
- **The number has one definition site.** No `?? 64 * 1024` at a call site, no
  copy inline. Passing the constant through a parameter, as `leaseMs` does, is
  not a second site; a *different* number at the call site is.
- **Export it**, so the open-value test can read it.
- `Without it:` is the [justification](#premature-limits-are-not-preferred)
  where a reviewer will see it, and `Trips:` is what a reader cannot recover from
  the code once the value is real.

## Keeping it open

- **Do not set it later in the same change.** The value looks obvious exactly
  when you have the least evidence for it.
- **Do not smuggle it in**: no call-site default, config file, Wrangler
  variable, or number written into a document as though it were decided.
- **Never open a limit that already exists.** Widening or removing a live bound
  is a security change: it needs the same approval as setting one, and a
  changelog entry in the module document that owns it.
- **Check whether a nearby limit already bounds the same resource.** A second
  open constant for something already capped is a permanent report row nobody
  can act on.

## When to ask before you finish

Shipping open is honest only when the code *without* your guard is what ships
anyway. The test: **does this change introduce the unbounded path?**

- **No**: the path was already unbounded and you are adding the first guard.
  The open placeholder is today's behavior made visible. Report it and finish.
- **Yes**: a new endpoint, fan-out, retry loop, or allocation sized by caller
  input. Shipping open would be a regression you wrote. Stop, ask for the
  number with the arithmetic that frames it, and set what you are given.

Always ask rather than ship open when the path is reachable without a key,
allocates memory in proportion to outside input, or spends money per
iteration. Ask in the session when someone is there, and in the pull request
description when nobody is.

## The handover report

Every change that opened a limit ends by listing them: in the final message to
whoever asked for the work, and in the pull request's **Security and trust
model** section, with each also named under **Reviewer notes** as deferred work
([`pull-requests.md`](pull-requests.md)). Generate the list from the tree:

```bash
rg -n "LIMIT UNSET" --glob '!docs/**'
```

| Constant | File | Bounds | Open value | On trip | Derive from | Safe open? |
| --- | --- | --- | --- | --- | --- | --- |
| `MAX_MCP_RESULT_BYTES` | `packages/server/src/sessions/mcp.ts` | bytes of one MCP result | `+Infinity` | refusal to the model, turn continues | Worker memory ÷ results held per turn | yes: the path reads the body unbounded today |

Each row carries its `Without it:` line into the pull request. A row that
cannot state one does not belong in the table, and its constant does not belong
in the tree.

**Propose a number for each row, and show where it comes from.** Frame it as
arithmetic against a published limit and **write out every assumption the sum
rests on**, because those, not the total, are what the team is asked to
confirm. "128 MB of memory, therefore 16 MB per result" hides the two numbers
that matter: how many results a turn holds at once, and how much memory the
rest of the turn needs. State plainly what stays unprotected until each row is
set.

## Setting the value once the team answers

1. Replace the value and delete the `LIMIT UNSET` line. Keep the other fields,
   and replace `Derive from:` with the derivation used and who decided it.
2. Point the enforcement test at the real constant, and replace the open-value
   test with one asserting a legitimate payload still passes.
3. **Add a changelog entry** to the module document that owns the area, with
   the number and what it comes from
   ([`module-documents.md`](module-documents.md#what-earns-an-entry)). If the
   module has no document, the derivation lives in the comment and the pull
   request.
4. If the number came from a person rather than an argument, say so: "set by
   the team; the reasoning is not recorded beyond the value" is a true entry,
   and per [`module-documents.md`](module-documents.md#rules) an invented reason
   is worse than none.

## Verification

Two tests, both held to [`testing.md`](testing.md#prove-the-test-can-fail):

- **The enforcement test** passes a finite limit into the guard and asserts the
  rejection and what the caller sees.
- **The open-value test** asserts that at the constant's current value nothing
  is rejected, delayed, or truncated. It catches a placeholder wired into a
  timer, a `LIMIT`, or a serialized payload.

Never assert on the constant's literal value. A test that pins `+Infinity`
fails the day the team sets the number.

Before calling the change done, confirm that `rg -n "LIMIT UNSET" --glob
'!docs/**'` returns exactly the rows you reported, then run `pnpm lint`,
`pnpm typecheck`, and the tests that cover what you touched.
