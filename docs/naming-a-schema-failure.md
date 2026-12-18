# Naming a schema failure

A `ZodError` knows what was wrong and where. This document is about the
boundaries that throw that away, and the one set of helpers that keeps it.

## The rule

**A rejection that reaches a log, an operator, a caller across a network hop,
or a person must name the field it rejected.** The rule is in
[`AGENTS.md`](../AGENTS.md#naming-a-schema-failure); this is the reasoning
behind it.

## Why this needs a rule

The reason for a failure is usually computed before the boundary that reports
it, and then dropped there. Each of these drops looks sensible when it is
written:

- **A serializer drops it.** A thrown `ZodError` that crosses a process or RPC
  boundary often arrives as a bare `Error` with a stack and nothing else. Code
  that "just throws" loses the issues without anyone choosing to.
- **A careful helper drops it.** A function that turns errors into a code for an
  indexed log field rightly refuses to copy an arbitrary message, because
  provider prose and user content must not land there. Unless it is told that a
  schema rejection's *structure* is safe, it answers with a generic code.
- **A returned failure drops it.** An adapter that throws gets its code logged;
  one that returns `{ ok: false, message }` often gets nothing.

The earlier product hit all three in one week, and each cost its own diagnosis
of the same bug. That catalogue described the deleted product and is in git
history.

## What is safe to carry

**Issue codes and *declared* field names are schema shape. Everything else is
data.** So `tools.0.server_url:invalid_format` may be logged and may cross a
hop. What was in that field may not.

The line is narrower than "the path is safe":

- **`issue.path` is only schema shape when the schema declares its keys.** Under
  `z.record`, the segments are keys of the rejected *value*. A schema keyed by
  email address, title, or token would put that key into a log line or a code.
  Reducing it to the code's character class does not help:
  `alex@example.com` becomes `alex_example.com`, the same value with the
  punctuation moved.
- **`issue.keys` on `unrecognized_keys` come from the rejected object**, not the
  schema. Between two of our own components that is the whole diagnosis of a
  version skew. From an outside caller or a provider it is whatever they sent.

`describeZodIssues` therefore emits a path segment only when it is an array
index or looks like a declared property name (a JavaScript identifier), and
writes `_key_` for anything else. The shape of the segment decides, because
nothing on a `ZodIssue` says which kind it is. `namesUnknownKeys` opts into
the `unrecognized_keys` names, and belongs only on a boundary where both sides
are our own code.

## A returned failure owes a code, not its message

An adapter's `message` is written for a person, and an adapter may fill it from
a caught provider error. Nothing downstream can tell that text from safe text.
So a returned failure carries a code the adapter writes itself, naming a
condition it already tells apart, and the log records that code. It never
records the message.

## The primitive

`packages/contracts/src/zod-diagnostics.ts`, imported as
`@rally/contracts/zod-diagnostics`:

- `describeZodIssues(error, options?)`: the failing paths and issue codes, the
  first three, with undeclared segments withheld. The whole value is spelled
  `-root-`.
- `zodDiagnosticCode(error, label, options?)`: `<label>_invalid:<issues>`,
  reduced by `codeShaped`, or `null` for anything that is not a `ZodError`, so a
  caller keeps its own codes for every other failure.
- `codeShaped(text)`: the text reduced to the character class and length a
  code-shaped field carries.
- `isCodeShaped(text)`: whether a string already has that shape. No whitespace
  means it cannot be prose, but it can still carry a value after a colon, so
  this is a limit on what a string can be, never a reason to trust it.
- `describeZodPath(path)`: a failing path as `param` spells it, with array
  indexes and declared field names kept and a record key withheld as `_key_`.
- `isDiagnosticCode(text)`: whether a string has the shape `zodDiagnosticCode`
  composes (a label, `_invalid`, then the issues). No boundary uses it today.
- `DIAGNOSTIC_CODE_MAX_LENGTH`: 120.

One implementation, on purpose. An earlier version lived in one boundary,
spelled the root path `(root)`, and so fell outside the character class its
consumer required: the case with the least other evidence lost its name. A
boundary that writes its own is a boundary that drifts.

## Where it is used

| Call site | Reports |
| --- | --- |
| `packages/server/src/errors.ts` | `fromZodError` answers a rejected request body with a 400 `invalid_field`: `param` is the first failing path, with a record key withheld as `_key_` by `describeZodPath`, and the message is `<param>: <describeZodIssues>`. When the first issue is a refinement's (`custom`), the message is `<param>: <the refinement's message>` instead: that text is written in the schema and says what the field must be, never what it was, so a refinement message must never quote its input. `responses.ts`, `compact.ts`, `tools.ts`, `sessions/routes.ts` and `sessions/events.ts` use it. |
| `apps/platform/src/platform.ts` | `parse` answers a rejected platform request body the same way, `param` from `describeZodPath`. |
| `packages/server/src/errors.ts` | `logUnexpectedError` logs `rally_unhandled_error` with the error's name, `zodDiagnosticCode(error, "unhandled")` and the throwing frame, never the message. `toErrorResponse`, the stateless stream, the session event sink, `logIfUnexpected` (a failure after the caller left) and the platform's own fetch handler use it; `@rally/server` exports it. |
| `packages/server/src/sessions/turn.ts` | A turn's `session.turn.failed` error is built with `failureBody`, so an unexpected error is logged by `logUnexpectedError` and stored as `internal_error`, while a `RallyError` or upstream failure keeps its own code. |
| `packages/server/src/errors.ts` | `providerCode` keeps an upstream's error code only when `codeShaped` leaves it unchanged (truncation aside), else a Rally fallback such as `http_<status>`. An object, a number with a fraction or a sentence never reaches the log or the caller. |
| `apps/platform/src/stripe.ts` | A refused Checkout keeps Stripe's error code as `stripe_<code>` only when `codeShaped` leaves it unchanged, else `stripe_http_<status>`. The message is Rally's own; Stripe's message, which quotes part of the secret key when the key is wrong, reaches neither the caller nor the `rally_stripe_error` log line. |

Adopt the helpers at the next boundary you touch that would otherwise say
`internal_error` or `unexpected_error`.

## What it costs

`codeShaped` truncates at `DIAGNOSTIC_CODE_MAX_LENGTH`, so a rejection with
three deep paths can lose its third issue without saying so. A code that looks
cut off mid-path probably was.

The label is the caller's and describes the *boundary*, not which side was
wrong. Choose it for the reader of the log.

## Changelog

The earlier entries described the deleted product and are in git history.
