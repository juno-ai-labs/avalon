import { codeShaped, describeZodIssues, describeZodPath, isCodeShaped, zodDiagnosticCode } from "@rally/contracts/zod-diagnostics";
import type { z } from "zod";

/**
 * Every error Rally answers with, in the OpenAI envelope so existing clients
 * parse it. `param` is the path of the rejected field and the message never
 * repeats a rejected value.
 */
export class RallyError extends Error {
  readonly status: number;
  readonly type: string;
  readonly code: string;
  readonly param: string | null;

  constructor(status: number, code: string, message: string, param: string | null = null, type?: string) {
    super(message);
    this.name = "RallyError";
    this.status = status;
    this.code = code;
    this.param = param;
    this.type = type ?? defaultType(status);
  }

  toResponse(): Response {
    return jsonResponse(
      { error: { type: this.type, code: this.code, param: this.param, message: this.message } },
      this.status,
    );
  }
}

function defaultType(status: number): string {
  if (status === 401) return "authentication_error";
  if (status === 402) return "insufficient_credits";
  if (status === 404) return "not_found_error";
  if (status === 409) return "conflict_error";
  if (status === 429) return "rate_limit_error";
  if (status >= 500) return "api_error";
  return "invalid_request_error";
}

export function invalidField(param: string, message: string, code = "invalid_field"): RallyError {
  return new RallyError(400, code, `${param}: ${message}`, param);
}

/**
 * A schema rejection named by its first failing path and issue code, never by
 * the value it rejected (docs/naming-a-schema-failure.md). A refinement's own
 * message is used when it is the first issue.
 */
export function fromZodError(error: z.ZodError, prefix = ""): RallyError {
  const first = error.issues[0];
  const path = [prefix, first ? describeZodPath(first.path) : ""].filter((part) => part !== "").join(".");
  const param = path === "" ? null : path;
  // A refinement's message is written in the schema, by Rally, and says what
  // the field must be, never what it was; so it may cross.
  if (first?.code === "custom" && param !== null) return invalidField(param, first.message);
  // Each described issue starts with its own path, so the message repeats
  // only the prefix the issues do not carry.
  return new RallyError(400, "invalid_field", `${prefix === "" ? "" : `${prefix}.`}${describeZodIssues(error)}`, param);
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * Upstream statuses that say the request itself was wrong: a model id that
 * does not exist, a context too long, a field the provider refused. Retrying
 * cannot fix them, so they reach the caller as a 400, which the OpenAI SDK
 * does not retry. A 401, 402 or 403 is the deployment's key or account, not
 * the caller's request, and stays a 502 with every 5xx.
 */
const REJECTED_REQUEST = new Set([400, 404, 413, 422]);

/**
 * An upstream failure, carried to the caller as a 400 when the upstream
 * rejected the request, the upstream's own 429, or a 502. The message is the
 * upstream's own text: data, which goes to the server's log and never to the
 * caller (docs/naming-a-schema-failure.md).
 */
export class UpstreamError extends Error {
  readonly status: number;
  readonly upstreamCode: string;

  constructor(status: number, upstreamCode: string, message: string) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
    this.upstreamCode = upstreamCode;
  }

  /** What the caller is told: the status and the upstream's code, in Rally's words. */
  toRallyError(): RallyError {
    if (this.status === 429) {
      return new RallyError(429, "rate_limited", `The upstream is rate limiting (${this.upstreamCode}). Retry after a pause.`);
    }
    if (REJECTED_REQUEST.has(this.status)) {
      return new RallyError(
        400,
        "upstream_rejected",
        `The upstream rejected the request (HTTP ${this.status}, ${this.upstreamCode}). Check the model and the fields sent to it.`,
      );
    }
    return new RallyError(502, "upstream_error", `The upstream failed (${this.upstreamCode}).`);
  }
}

/**
 * A provider's error code as Rally carries it: kept when it is code-shaped
 * (a string or integer in the code character class, truncated to a code's
 * length), else `fallback`. A code with a space is prose, and an object is
 * no code at all; neither reaches a log or a caller.
 */
export function providerCode(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value : typeof value === "number" && Number.isInteger(value) ? String(value) : "";
  const shaped = codeShaped(text);
  return isCodeShaped(shaped) && text.startsWith(shaped) ? shaped : fallback;
}

/**
 * An error the upstream reported. Its status and code are logged here; its
 * own message is not, because provider prose may quote the request
 * (docs/naming-a-schema-failure.md). Its code is reduced by `providerCode`,
 * `fallback` standing in for one that is not code-shaped. The caller gets
 * only the code (`toRallyError`).
 */
export function upstreamError(status: number, reported: unknown, fallback: string, upstreamMessage: string | null): UpstreamError {
  const code = providerCode(reported, fallback);
  // The upstream's own prose stays out of the log too: it may quote the request.
  console.warn(JSON.stringify({ event: "rally_upstream_error", status, code }));
  return new UpstreamError(status, code, upstreamMessage ?? `HTTP ${status}`);
}

/**
 * Logs an error Rally did not expect, for the operator. It records the error's
 * name, a schema failure's paths and codes, and where it was thrown; never its
 * message, which may hold a value from a request or a row.
 */
export function logUnexpectedError(error: unknown): void {
  const frame = error instanceof Error ? error.stack?.split("\n").find((line) => line.trimStart().startsWith("at "))?.trim() : undefined;
  console.error(JSON.stringify({
    event: "rally_unhandled_error",
    name: error instanceof Error ? error.name : typeof error,
    code: zodDiagnosticCode(error, "unhandled"),
    at: frame ?? null,
  }));
}

/**
 * Logs `error` when it is one Rally did not expect: not a refusal, not an
 * upstream failure (logged where it was made), and not `abortReason`, the
 * caller's own leaving. For a failure nobody is left to be told about.
 */
export function logIfUnexpected(error: unknown, abortReason?: unknown): void {
  if (error instanceof RallyError || error instanceof UpstreamError) return;
  if (abortReason !== undefined && error === abortReason) return;
  logUnexpectedError(error);
}

/** What a failure tells the caller once a stream has started: a code and Rally's message. */
export function failureBody(error: unknown, fallback: string): { code: string; message: string } {
  const rally = error instanceof UpstreamError ? error.toRallyError() : error instanceof RallyError ? error : null;
  if (rally) return { code: rally.code, message: rally.message };
  logUnexpectedError(error);
  return { code: "internal_error", message: fallback };
}

export function toErrorResponse(error: unknown): Response {
  if (error instanceof RallyError) return error.toResponse();
  if (error instanceof UpstreamError) return error.toRallyError().toResponse();
  // The reason goes to the server's own log, never to the caller.
  logUnexpectedError(error);
  return new RallyError(500, "internal_error", "Rally failed while handling this request.").toResponse();
}
