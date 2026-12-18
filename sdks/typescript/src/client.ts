import { RETRY_POLICY } from "./core.js";
import type { RetryDelay, Transport } from "./core.js";
import { RallyError } from "./error.js";
import { Responses } from "./resources/responses.js";
import { Sessions } from "./resources/sessions.js";

export interface ClientOptions {
  /** Default: the `RALLY_API_KEY` environment variable. */
  apiKey?: string | undefined;
  /**
   * Where the Rally server is, such as `https://rally.example.com`, without
   * `/v1`. Default: the `RALLY_BASE_URL` environment variable. There is no
   * built-in default, because Rally is self-hosted first.
   */
  baseURL?: string | undefined;
  /** Milliseconds to wait for each attempt of every call. No default: calls wait as long as the platform does. */
  timeout?: number | undefined;
  /** How many times to try a failed call again. No default: one attempt. */
  maxRetries?: number | undefined;
  /** How to space retries Rally gave no `Retry-After` for. No default: such a retry is sent at once. */
  retryDelay?: RetryDelay | undefined;
  /** Headers sent with every call. */
  defaultHeaders?: Record<string, string> | undefined;
  /** The `fetch` to call. Default: the global one. */
  fetch?: typeof fetch | undefined;
}

/** An environment variable, on any runtime that has them; undefined where reading one is not allowed. */
function readEnv(name: string): string | undefined {
  const scope = globalThis as { process?: { env?: Record<string, string | undefined> }; Deno?: { env?: { get(name: string): string | undefined } } };
  try {
    return scope.process?.env?.[name]?.trim() || scope.Deno?.env?.get(name)?.trim() || undefined;
  } catch {
    // Deno without --allow-env throws.
    return undefined;
  }
}

/** Whether a base URL is an absolute http or https URL with a host. */
function isHttpURL(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.host !== "";
  } catch {
    return false;
  }
}

/**
 * The Rally client.
 *
 * ```ts
 * const rally = new Rally({ baseURL: "https://rally.example.com", apiKey: process.env.RALLY_API_KEY });
 * const response = await rally.responses.create({ model: "openai/gpt-5-mini", input: "Hello" });
 * console.log(response.output_text);
 * ```
 */
export class Rally {
  readonly baseURL: string;
  readonly responses: Responses;
  readonly sessions: Sessions;
  /** Kept in a private field, so inspecting or serializing the client never shows it. */
  readonly #apiKey: string;

  constructor(options: ClientOptions = {}) {
    const apiKey = options.apiKey ?? readEnv("RALLY_API_KEY");
    if (!apiKey) {
      throw new RallyError("No Rally API key. Pass `apiKey` to `new Rally()`, or set the RALLY_API_KEY environment variable.");
    }
    const baseURL = options.baseURL ?? readEnv("RALLY_BASE_URL");
    if (!baseURL) {
      throw new RallyError("No Rally base URL. Pass `baseURL` to `new Rally()`, or set the RALLY_BASE_URL environment variable.");
    }
    if (!isHttpURL(baseURL)) {
      throw new RallyError("The Rally base URL must be an absolute http or https URL, such as https://rally.example.com.");
    }
    this.#apiKey = apiKey;
    this.baseURL = baseURL;
    const customFetch = options.fetch;
    const defaultHeaders = options.defaultHeaders ?? {};
    const transport: Transport = {
      baseURL,
      // Bound at call time, so a test or polyfill that replaces the global later is used.
      fetch: customFetch ?? ((input, init) => fetch(input, init)),
      timeout: options.timeout,
      maxRetries: options.maxRetries,
      retryDelay: options.retryDelay,
      headers: () => ({ ...defaultHeaders, authorization: `Bearer ${this.#apiKey}` }),
      retryPolicy: RETRY_POLICY,
    };
    this.responses = new Responses(transport);
    this.sessions = new Sessions(transport);
  }
}
