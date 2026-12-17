/**
 * The one error every Rally call raises: a non-2xx answer, a streamed `error`
 * or `response.failed` event, a stream cut short, or a transport failure.
 *
 * Its fields come from Rally's error body, `{"error": {type, code, param,
 * message}}`, so a caller can branch on `code` and read which field `param`
 * names. A failure that never reached Rally (a refused connection, a client
 * timeout) has `status: null` and keeps the runtime's own error as `cause`.
 *
 * The message is Rally's own, or one this library wrote. It never holds the
 * API key or anything from the request body, so it is safe to log.
 */
export class RallyError extends Error {
  override readonly name = "RallyError";
  /** The HTTP status, or null when there was no HTTP answer to read one from. */
  readonly status: number | null;
  /** Rally's error class, such as `authentication_error` or `invalid_request_error`. */
  readonly type: string | null;
  /** The machine-readable reason, such as `invalid_api_key` or `invalid_field`. */
  readonly code: string | null;
  /** The path of the field Rally rejected, such as `model` or `participants[1].id`. */
  readonly param: string | null;

  constructor(
    message: string,
    fields: { status?: number | null; type?: string | null; code?: string | null; param?: string | null; cause?: unknown } = {},
  ) {
    super(message, fields.cause === undefined ? undefined : { cause: fields.cause });
    this.status = fields.status ?? null;
    this.type = fields.type ?? null;
    this.code = fields.code ?? null;
    this.param = fields.param ?? null;
  }
}

/** Reads Rally's `{"error": {...}}` envelope from a body; anything else is null. */
export function readErrorBody(body: unknown): { type: string | null; code: string | null; param: string | null; message: string | null } | null {
  if (typeof body !== "object" || body === null) return null;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return null;
  const field = (name: string): string | null => {
    const value = (error as Record<string, unknown>)[name];
    return typeof value === "string" ? value : null;
  };
  return { type: field("type"), code: field("code"), param: field("param"), message: field("message") };
}

/** The error for a non-2xx answer, from the status and the body text. */
export function errorFromResponse(status: number, text: string): RallyError {
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: a proxy or load balancer answered, not Rally.
  }
  const fields = readErrorBody(body);
  if (!fields) return new RallyError(`Rally answered ${status} without an error body.`, { status });
  return new RallyError(fields.message ?? `Rally answered ${status}.`, { status, type: fields.type, code: fields.code, param: fields.param });
}
