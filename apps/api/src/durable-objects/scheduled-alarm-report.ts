/**
 * How every scheduling object reports an entry the base has gated.
 *
 * The retry gate holds an entry whether its handler threw or came back due at
 * the same instant, and `attempt` counts both: it is consecutive attempts
 * without progress. The reporting policy is therefore one policy, whichever
 * hook observed the attempt — a warning while it could still be a blip, an
 * error once it has held long enough to be a defect, and one operator
 * notification at exactly that threshold, so an episode that alternates
 * throws and stalls is still reported once. Each object supplies its own
 * identity fields and the `waitUntil` the notification rides on, because a
 * hook cannot await. `docs/durable-object-alarms.md` and `docs/ops-alerting.md`
 * are the module documents.
 */
import { codeShaped, describeZodIssues, isCodeShaped } from "@rally/contracts/zod-diagnostics";
import { z } from "zod";

import type { Env } from "../env";
import { diagnosticErrorCode, logError, logWarn } from "../observability/logger";
import { notifyOps } from "../observability/ops-slack-notifier";

/**
 * Consecutive attempts without progress before an entry is reported outside
 * the log.
 *
 * One can be a race — a directory row the Queue has not caught up to — and
 * two a slow dependency. By the third the same entry has held across a couple
 * of minutes of growing backoff, which is a source the pass does not move or a
 * handler that cannot complete. The notification fires at this attempt
 * exactly, so one episode is one message however long it lasts.
 */
export const SCHEDULED_ALARM_ALERT_ATTEMPT = 3;

export interface ScheduledAlarmAttemptReport {
  /** The log event, and the notice's identity: `<object>_scheduled_alarm_failed` or `_stalled`. */
  event: string;
  /** What happened and where to look, in one sentence; the attempt and the hold are appended here. */
  summary: string;
  attempt: number;
  /** Identity only: ids, kinds, keys, codes. This text may leave Avalon. */
  fields: Record<string, string | number | boolean | null>;
}

/**
 * A handler's error, reduced to something that may leave Avalon.
 *
 * A thrown message is a code in the cases that matter — `terminal_provider_unavailable`,
 * `r2_delete_failed` — but nothing guarantees it: a Zod issue list, a V8 parse
 * error quoting a stored row, a provider SDK's prose all arrive the same way.
 * The log row keeps the message (`scheduledAlarmLogError`); the notice carries it only when it has the
 * shape of a code, and names the error class otherwise.
 *
 * A schema rejection is the one exception with structure worth keeping. A
 * handler that parses a stored row — an accepted definition, a schedule's
 * JSON — against a schema that has since moved throws a `ZodError` on this
 * side of any hop, issues intact. Its message is a JSON blob the notice
 * cannot carry; its paths and issue codes are schema shape, not member data,
 * and are what an operator needs. The class name stays in front so the notice
 * still reads as the error it was, with the field appended where before there
 * was nothing.
 */
export function scheduledAlarmErrorCode(error: unknown): string {
  if (error instanceof z.ZodError) return codeShaped(`handler_error:ZodError:${describeZodIssues(error)}`);
  const message = error instanceof Error ? error.message : "";
  if (isCodeShaped(message)) return message;
  return error instanceof Error && /^[A-Za-z]{1,60}$/u.test(error.name) ? `handler_error:${error.name}` : "handler_error";
}

/**
 * A handler's error as log-row fields: a `code` that groups, and the thrown
 * message beside it in `error_message` when the message is not that code.
 *
 * Local to this report on purpose. Its row has always carried the thrown
 * message; this only moves the text out of `code`, where a provider's
 * sentence with a sandbox id in it made every failure its own group. It is
 * not a general way to log a failure: `docs/naming-a-schema-failure.md` keeps
 * runtime and provider text out of indexed fields everywhere else, and a row
 * that carried only a vetted code must not start carrying text through this.
 *
 * A code-shaped message is the code, as the notice reads it. That keeps
 * `terminal_final_diff_failed:exit_128` grouping as itself, and it is not a
 * bound: the code-shaped messages that carry a value (a column name, a key)
 * group per value, as they always did here. Anything else is named by
 * `diagnosticErrorCode`, the provider's or runtime's own code where it knows
 * one, and otherwise by the notice's `handler_error:<ErrorClass>`.
 */
export function scheduledAlarmLogError(error: unknown): { code: string; error_message?: string } {
  const message = error instanceof Error ? error.message.trim() : "";
  if (isCodeShaped(message)) return { code: message };
  const diagnostic = diagnosticErrorCode(error, "handler_error");
  const code = diagnostic === "handler_error" ? scheduledAlarmErrorCode(error) : diagnostic;
  return message ? { code, error_message: message } : { code };
}

export function reportScheduledAlarmAttempt(
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
  report: ScheduledAlarmAttemptReport & { error?: unknown },
): void {
  const { error, ...rest } = report;
  // The row gets a code and, beside it, the message; the notice gets the
  // code alone. Only a failure carries an error at all.
  const logged = { ...rest.fields, attempt: rest.attempt, ...(error === undefined ? {} : scheduledAlarmLogError(error)) };
  const noticed = { ...rest.fields, attempt: rest.attempt, ...(error === undefined ? {} : { code: scheduledAlarmErrorCode(error) }) };
  if (rest.attempt < SCHEDULED_ALARM_ALERT_ATTEMPT) {
    logWarn(env, rest.event, logged);
    return;
  }
  logError(env, rest.event, logged);
  if (rest.attempt !== SCHEDULED_ALARM_ALERT_ATTEMPT) return;
  // The gate is already persisted; a notification lost to an eviction costs
  // one message, which is why it is not awaited.
  const summary = `${rest.summary} This is attempt ${rest.attempt} without progress; the entry is held behind its retry gate and retried up to every 30 minutes, and this message is not repeated while that continues.`;
  waitUntil(notifyOps(env, { event: rest.event, summary, fields: noticed }).catch(() => undefined));
}
