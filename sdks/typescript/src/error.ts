/**
 * The error every Rally call raises: a non-2xx answer, a streamed `error` or
 * `response.failed` event, a stream cut short, or a transport failure. So
 * `error instanceof RallyError` is true for all of them, and a subclass says
 * which: {@link APIStatusError}, {@link APIConnectionError},
 * {@link APITimeoutError} or {@link StreamError}.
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
  override readonly name: string = "RallyError";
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

/** Rally answered with a status outside 2xx. Branch on `status` or `code`. */
export class APIStatusError extends RallyError {
  override readonly name: string = "APIStatusError";
  declare readonly status: number;
}

/**
 * The connection failed: before Rally answered, or while a stream was being
 * read. The runtime's error is `cause`. One thrown while reading a stream
 * came after Rally accepted the request, so the turn may have run.
 */
export class APIConnectionError extends RallyError {
  override readonly name: string = "APIConnectionError";
}

/** An attempt ran past the `timeout` option. */
export class APITimeoutError extends APIConnectionError {
  override readonly name: string = "APITimeoutError";
}

/**
 * A stream whose content was wrong, on a connection that did not fail: an
 * `error` or `response.failed` event, a response stream that ended before
 * its final event, or any stream that ended inside an event. `status` is
 * null, because the answer itself was a 200. A connection that drops while a
 * stream is read throws `APIConnectionError`.
 */
export class StreamError extends RallyError {
  override readonly name: string = "StreamError";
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
export function errorFromResponse(status: number, text: string): APIStatusError {
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: a proxy or load balancer answered, not Rally.
  }
  const fields = readErrorBody(body);
  if (!fields) return new APIStatusError(`Rally answered ${status} without an error body.`, { status });
  return new APIStatusError(fields.message ?? `Rally answered ${status}.`, { status, type: fields.type, code: fields.code, param: fields.param });
}
