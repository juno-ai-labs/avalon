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
 * A handler's error as one code, for the log row and the notice alike.
 *
 * Typed codes come first, so a provider's own code is never displaced by its
 * text: a schema rejection names its paths and issue codes, and anything
 * `diagnosticErrorCode` can name (an `ApiError`, an object port's refusal,
 * `TerminalProviderError`'s `DaytonaError:503`, a runtime failure) is named
 * that way. Then a code-shaped message is the code, value and all; those that
 * carry a column name or a key group per value, as they always did. Anything
 * else is `handler_error:<ErrorClass>`.
 */
export function scheduledAlarmErrorCode(error: unknown): string {
  if (error instanceof z.ZodError) return codeShaped(`handler_error:ZodError:${describeZodIssues(error)}`);
  const typed = diagnosticErrorCode(error, "handler_error");
  if (typed !== "handler_error") return typed;
  const message = error instanceof Error ? error.message.trim() : "";
  if (isCodeShaped(message)) return message;
  return error instanceof Error && /^[A-Za-z]{1,60}$/u.test(error.name) ? `handler_error:${error.name}` : "handler_error";
}

/**
 * The thrown text for the log row's `detail`, with its `cause`'s text after it.
 *
 * A wrapper that keeps a platform's sentence out of its code puts that
 * sentence in `cause` (`createConnectorPollWorkflow` throws
 * `connector_poll_workflow_create_failed` around whatever `Workflow.create`
 * said). Reading only `message` left `detail` equal to the code and so
 * dropped, and the row had no reason at all. The cause is read one level
 * deep, as `platformErrorCode` reads it.
 */
function failureDetail(error: unknown): string {
  if (!(error instanceof Error)) return "";
  const own = error.message.trim();
  const cause = (error as Error & { cause?: unknown }).cause;
  const caused = cause instanceof Error ? cause.message.trim() : "";
  if (!caused || caused === own) return own;
  return own ? `${own}: ${caused}` : caused;
}

export function reportScheduledAlarmAttempt(
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
  report: ScheduledAlarmAttemptReport & { error?: unknown },
): void {
  const { error, ...rest } = report;
  // One code for both; the row alone keeps the thrown text, in `detail`
  // (docs/runbook.md, "Log shape"). Only a failure carries an error at all.
  const code = error === undefined ? null : scheduledAlarmErrorCode(error);
  const detail = failureDetail(error);
  const failure = code === null ? {} : { code, ...(detail && detail !== code ? { detail } : {}) };
  const logged = { ...rest.fields, attempt: rest.attempt, ...failure };
  const noticed = { ...rest.fields, attempt: rest.attempt, ...(code === null ? {} : { code }) };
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
