import { APIConnectionError, APITimeoutError, RallyError, StreamError, errorFromResponse, readErrorBody } from "./error.js";
import { readServerSentEvents } from "./sse.js";

/** Options for one call. Each overrides the client's option of the same name. */
export interface RequestOptions {
  /** Aborts the call, and a stream's reading, when it fires. The signal's reason is what the call throws. */
  signal?: AbortSignal | undefined;
  /**
   * Milliseconds to wait for each attempt: for the whole body of a JSON answer,
   * and for the headers of a stream. No default: without one, a call waits as
   * long as the platform does.
   */
  timeout?: number | undefined;
  /** How many times to try again after a connection failure, a timeout, or a 408, 429 or 5xx answer. No default: one attempt. */
  maxRetries?: number | undefined;
  /** How to space retries Rally gave no `Retry-After` for. No default: such a retry is sent at once. */
  retryDelay?: RetryDelay | undefined;
  /** Extra headers for this call. */
  headers?: Record<string, string> | undefined;
}

/**
 * The wait before a retry Rally gave no `Retry-After` for: a random number of
 * milliseconds up to a ceiling that starts at `initial` and doubles with each
 * retry, never past `max`, so clients retrying an overloaded server spread out
 * instead of arriving together. A `max` below `initial` is raised to it.
 */
export interface RetryDelay {
  initial: number;
  max: number;
}

/** What the transport needs from a client. */
export interface Transport {
  readonly baseURL: string;
  readonly fetch: typeof fetch;
  readonly timeout: number | undefined;
  readonly maxRetries: number | undefined;
  readonly retryDelay: RetryDelay | undefined;
  readonly headers: () => Record<string, string>;
  /** What the SDK itself fixes about retries. The client passes RETRY_POLICY; a test passes its own. */
  readonly retryPolicy: RetryPolicy;
}

/**
 * LIMIT UNSET: open, enforcing nothing. Awaiting a value from the team; see
 * docs/adding-security-defensive-and-other-limits.md.
 *
 * Bounds: the longest `Retry-After` wait a retry honors.
 * Without it: a server or proxy that answers 503 with `Retry-After: 86400`
 *   holds the call for a day; the per-attempt `timeout` does not cover the
 *   wait between attempts. Checked 2026-12-17: `send` below sleeps for any
 *   `Retry-After`, stopped only by the caller's own signal.
 * Direction: upper bound; the open value is +Infinity.
 * Trips: the call stops retrying and raises the answer it got as a RallyError.
 * Derive from: the longest wait Rally's own 429 and 503 answers ask for,
 *   against how long a caller will wait in all.
 */
export const MAX_RETRY_AFTER_MS = Number.POSITIVE_INFINITY;

/** What the SDK itself fixes about retries. */
export interface RetryPolicy {
  /** The longest Retry-After honored; see MAX_RETRY_AFTER_MS. */
  readonly maxRetryAfterMs: number;
  /** A number in [0, 1), for jitter. */
  readonly random: () => number;
}

/** The policy every client uses. */
export const RETRY_POLICY: RetryPolicy = { maxRetryAfterMs: MAX_RETRY_AFTER_MS, random: () => Math.random() };

export interface Call {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  query?: Record<string, number | undefined>;
  body?: unknown;
  options?: RequestOptions | undefined;
}

/** How many retries a call makes: its own option, else the client's, else none. */
export function retriesFor(transport: Transport, options: RequestOptions | undefined): number {
  return options?.maxRetries ?? transport.maxRetries ?? 0;
}

/** The URL of a route: the base URL, which may carry a path prefix, then the route, then the query. */
export function buildURL(baseURL: string, path: string, query?: Record<string, number | undefined>): string {
  const url = `${baseURL.replace(/\/+$/u, "")}${path}`;
  const params = Object.entries(query ?? {}).filter((entry): entry is [string, number] => entry[1] !== undefined);
  if (params.length === 0) return url;
  return `${url}?${new URLSearchParams(params.map(([name, value]) => [name, String(value)])).toString()}`;
}

/** A path from fixed parts and caller-supplied ids, each id encoded as one segment. */
export function route(strings: TemplateStringsArray, ...ids: string[]): string {
  return strings.reduce((path, part, index) => `${path}${part}${index < ids.length ? encodeURIComponent(ids[index]!) : ""}`, "");
}

const RETRYABLE_STATUSES = new Set([408, 429]);

function retryable(status: number): boolean {
  return RETRYABLE_STATUSES.has(status) || status >= 500;
}

/** Milliseconds a `Retry-After` header asks for, or null when there is none to read. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const value = headers.get("retry-after");
  if (value === null || value.trim() === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/**
 * How long to wait before retry `retry` (0 for the first) after an answer:
 * what its `Retry-After` asks for, else the backoff. Null when `Retry-After`
 * asks for longer than the policy honors, so the call raises instead of waiting.
 */
export function retryDelayMs(retry: number, headers: Headers, delay: RetryDelay | undefined, policy: RetryPolicy): number | null {
  const asked = retryAfterMs(headers);
  if (asked === null) return backoffMs(retry, delay, policy);
  return asked > policy.maxRetryAfterMs ? null : asked;
}

/** Exponential backoff with full jitter: a random share of `initial` times 2^retry, capped at `max`. Zero with no delay set. */
export function backoffMs(retry: number, delay: RetryDelay | undefined, policy: RetryPolicy): number {
  if (delay === undefined || !(delay.initial > 0)) return 0;
  const ceiling = Math.min(delay.initial * 2 ** retry, Math.max(delay.max, delay.initial));
  return policy.random() * ceiling;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** One attempt's abort signal: the caller's, joined with this attempt's timeout when there is one. */
class Attempt {
  readonly signal: AbortSignal | undefined;
  private readonly timer: ReturnType<typeof setTimeout> | undefined;
  private readonly timeoutController: AbortController | undefined;

  constructor(
    private readonly callerSignal: AbortSignal | undefined,
    readonly timeout: number | undefined,
  ) {
    if (timeout === undefined) {
      this.signal = callerSignal;
      return;
    }
    this.timeoutController = new AbortController();
    this.timer = setTimeout(() => this.timeoutController!.abort(new DOMException(`No answer within ${timeout} ms.`, "TimeoutError")), timeout);
    this.signal = callerSignal ? AbortSignal.any([callerSignal, this.timeoutController.signal]) : this.timeoutController.signal;
  }

  /** Stops the timeout; the caller's signal still applies. */
  settle(): void {
    clearTimeout(this.timer);
  }

  /** What a failed fetch or body read throws: the caller's abort reason as is, else a RallyError. */
  failure(error: unknown): unknown {
    this.settle();
    if (this.callerSignal?.aborted) return this.callerSignal.reason;
    if (this.timeoutController?.signal.aborted) {
      return new APITimeoutError(`Rally did not answer within ${this.timeout} ms.`, { cause: this.timeoutController.signal.reason });
    }
    return new APIConnectionError("The connection to Rally failed.", { cause: error });
  }
}

/**
 * Sends a call, trying again as `maxRetries` allows. For a JSON call the body
 * is read inside the attempt, so a connection that breaks mid-body is retried
 * too; a stream returns once its headers arrive. A non-2xx answer that is not
 * retried becomes a RallyError.
 */
async function send(transport: Transport, call: Call, mode: "json" | "stream"): Promise<{ response: Response; attempt: Attempt; text: string }> {
  const { options } = call;
  const retries = retriesFor(transport, options);
  const timeout = options?.timeout ?? transport.timeout;
  const retryDelay = options?.retryDelay ?? transport.retryDelay;
  // Set in order, case-insensitively, so a caller's header replaces ours rather than joining it.
  const headers = new Headers({ accept: mode === "json" ? "application/json" : "text/event-stream" });
  if (call.body !== undefined) headers.set("content-type", "application/json");
  for (const [name, value] of Object.entries({ ...transport.headers(), ...options?.headers })) headers.set(name, value);
  const body = call.body === undefined ? undefined : JSON.stringify(call.body);
  const url = buildURL(transport.baseURL, call.path, call.query);
  for (let attemptNumber = 0; ; attemptNumber += 1) {
    const attempt = new Attempt(options?.signal, timeout);
    const last = attemptNumber >= retries;
    let response: Response;
    let text = "";
    try {
      response = await transport.fetch(url, { method: call.method, headers, ...(body === undefined ? {} : { body }), ...(attempt.signal ? { signal: attempt.signal } : {}) });
      if (mode === "json" || !response.ok) text = await response.text();
    } catch (error) {
      const failure = attempt.failure(error);
      if (last || !(failure instanceof RallyError)) throw failure;
      await sleep(backoffMs(attemptNumber, retryDelay, transport.retryPolicy), options?.signal);
      continue;
    }
    if (response.ok) {
      if (mode === "json") attempt.settle();
      return { response, attempt, text };
    }
    attempt.settle();
    const delay = last || !retryable(response.status) ? null : retryDelayMs(attemptNumber, response.headers, retryDelay, transport.retryPolicy);
    if (delay === null) throw errorFromResponse(response.status, text);
    await sleep(delay, options?.signal);
  }
}

/** A call whose answer is one JSON body. */
export async function requestJSON<T>(transport: Transport, call: Call): Promise<T> {
  const { response, text } = await send(transport, call, "json");
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new RallyError(`Rally answered ${response.status} with a body that is not JSON.`, { status: response.status, cause: error });
  }
}

/** How to read a stream's events. */
export interface StreamShape<Event> {
  /** The event types that end the stream; null when any clean end is an end. */
  terminal: ReadonlySet<string> | null;
  /** Applied to each event before it is yielded. */
  map?: (event: Event) => Event;
}

/**
 * A call whose answer is a server-sent event stream. Resolves once the headers
 * arrive, so a refused request raises here, before any iteration.
 */
export async function requestStream<Event>(transport: Transport, call: Call, shape: StreamShape<Event>): Promise<Stream<Event>> {
  const { response, attempt } = await send(transport, call, "stream");
  attempt.settle();
  // A proxy that drops `Accept` gets JSON back; reading that as a stream would yield nothing and no error.
  const contentType = response.headers.get("content-type");
  if (contentType?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream") {
    await response.body?.cancel().catch(() => undefined);
    throw new RallyError(`Rally answered ${response.status} with ${contentType ?? "no content type"} instead of an event stream.`, { status: response.status });
  }
  if (!response.body) throw new RallyError(`Rally answered ${response.status} with no body to stream.`, { status: response.status });
  return new Stream<Event>(decodeEvents<Event>(response.body, shape, attempt));
}

async function* decodeEvents<Event>(body: ReadableStream<Uint8Array>, shape: StreamShape<Event>, attempt: Attempt): AsyncGenerator<Event> {
  const { terminal, map } = shape;
  const frames = readServerSentEvents(body);
  let ended = false;
  try {
    for (;;) {
      let next: IteratorResult<{ event: string | null; data: string }>;
      try {
        next = await frames.next();
      } catch (error) {
        // The parser's own RallyError (a stream cut mid-event) is already the answer.
        throw error instanceof RallyError ? error : attempt.failure(error);
      }
      if (next.done) break;
      let data: unknown;
      try {
        data = JSON.parse(next.value.data);
      } catch (error) {
        throw new StreamError("Rally sent a stream event that is not JSON.", { cause: error });
      }
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new StreamError("Rally sent a stream event that is not a JSON object.");
      }
      const event = data as { type?: unknown };
      if (typeof event.type !== "string" && next.value.event !== null) event.type = next.value.event;
      if (event.type === "error") throw streamedError(event);
      if (event.type === "response.failed") throw failedResponseError(event);
      yield map ? map(event as Event) : (event as Event);
      if (terminal?.has(String(event.type))) ended = true;
    }
  } finally {
    await frames.return(undefined);
  }
  if (terminal && !ended) throw new StreamError("The stream ended before Rally sent its final event.");
}

/** A streamed `error` event: `{"type":"error","error":{code,message}}`, or the fields at the top level. */
function streamedError(event: Record<string, unknown>): StreamError {
  const fields = readErrorBody(event) ?? readErrorBody({ error: event });
  return new StreamError(fields?.message ?? "Rally reported an error in the stream.", {
    type: fields?.type === "error" ? null : fields?.type ?? null,
    code: fields?.code ?? null,
    param: fields?.param ?? null,
  });
}

/** A `response.failed` event, whose response carries `error: {code, message}`. */
function failedResponseError(event: Record<string, unknown>): StreamError {
  const fields = readErrorBody(event.response);
  return new StreamError(fields?.message ?? "Rally could not finish the response.", { code: fields?.code ?? null, type: fields?.type ?? null });
}

/**
 * What a list call returns. Await it for one page, or read it with `for await`
 * for every item from that page to the end of the list; each further page is
 * fetched when the loop reaches it.
 *
 * ```ts
 * const page = await rally.sessions.events.list(session.id, { limit: 100 });
 * for await (const event of rally.sessions.events.list(session.id)) console.log(event.type);
 * ```
 */
export class PagePromise<Page, Item> extends Promise<Page> implements AsyncIterable<Item> {
  readonly #items: (first: Promise<Page>) => AsyncGenerator<Item>;

  /** @internal */
  constructor(first: Promise<Page>, items: (first: Promise<Page>) => AsyncGenerator<Item>) {
    super((resolve, reject) => {
      first.then(resolve, reject);
    });
    this.#items = items;
  }

  /** `then`, `catch` and `finally` return plain promises: only the list call itself is iterable. */
  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }

  [Symbol.asyncIterator](): AsyncIterator<Item> {
    return this.#items(this);
  }
}

/**
 * The events of one streamed call, read with `for await`. It can be read
 * once. Leaving the loop early closes the connection.
 */
export class Stream<Event> implements AsyncIterable<Event> {
  #iterator: AsyncGenerator<Event> | null;

  /** @internal */
  constructor(iterator: AsyncGenerator<Event>) {
    this.#iterator = iterator;
  }

  [Symbol.asyncIterator](): AsyncIterator<Event> {
    const iterator = this.#iterator;
    if (!iterator) throw new RallyError("This stream was already read. A stream can be read once.");
    this.#iterator = null;
    return iterator;
  }
}
