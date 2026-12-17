import { describeZodIssues, describeZodPath } from "@rally/contracts/zod-diagnostics";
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
 * the value it rejected (docs/naming-a-schema-failure.md).
 */
export function fromZodError(error: z.ZodError, prefix = ""): RallyError {
  const first = error.issues[0];
  const path = [prefix, first ? describeZodPath(first.path) : ""].filter((part) => part !== "").join(".");
  const param = path === "" ? null : path;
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

/** An upstream failure, carried to the caller as a 502 or the upstream's own 429. */
export class UpstreamError extends Error {
  readonly status: number;
  readonly upstreamCode: string;

  constructor(status: number, upstreamCode: string, message: string) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
    this.upstreamCode = upstreamCode;
  }

  toRallyError(): RallyError {
    if (this.status === 429) {
      return new RallyError(429, "rate_limited", `The upstream is rate limiting: ${this.message}`);
    }
    return new RallyError(502, "upstream_error", `The upstream failed (${this.upstreamCode}): ${this.message}`);
  }
}

export function toErrorResponse(error: unknown): Response {
  if (error instanceof RallyError) return error.toResponse();
  if (error instanceof UpstreamError) return error.toRallyError().toResponse();
  // The reason goes to the server's own log, never to the caller.
  console.error(JSON.stringify({
    event: "rally_unhandled_error",
    name: error instanceof Error ? error.name : typeof error,
    message: error instanceof Error ? error.message : String(error),
  }));
  return new RallyError(500, "internal_error", "Rally failed while handling this request.").toResponse();
}
