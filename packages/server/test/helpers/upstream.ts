import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";

/** One scripted model step: text, function calls, or both. */
export interface Step {
  /** A finished reasoning item before the text. */
  reasoning?: string;
  text?: string;
  calls?: { name: string; arguments?: Record<string, unknown> }[];
  /** Milliseconds to wait before the response completes. Not a way to order two events: use `hold`. */
  delayMs?: number;
  /**
   * Waits on this promise after the output and before the final event, so a
   * test can stage an interleaving: wait until the call is open
   * (`upstream.responses.length`), do its write, then resolve the promise.
   */
  hold?: Promise<unknown>;
  /** Waits on this promise halfway through the text: some of it is sent and the message is not finished. */
  holdText?: Promise<unknown>;
  cost?: number;
  /** Usage fields to report beside the default token counts. */
  usage?: Record<string, unknown>;
  /** End with `response.failed` carrying this error, and the step's usage, instead of `response.completed`. */
  fail?: { code: string; message: string };
  /** End the stream after the output with no final response at all. */
  cutOff?: boolean;
  /** End with `response.incomplete` and this reason instead of `response.completed`. */
  incomplete?: { reason: string };
  /** Refuse the call with this HTTP status and error body instead of streaming. */
  refuse?: { status: number; code: string; message: string };
  /** Accept the call (a 200) and send only an `error` event with this code, as a provider that fails at once does. */
  errorEvent?: { code: string; message: string };
}

export type Script = (body: Record<string, unknown>) => Step;

/**
 * A stand-in for OpenRouter's Responses and Decisions routes: the one
 * upstream Rally talks to, which cannot run here. Each test scripts what the
 * model says and reads what Rally sent.
 */
export class FakeUpstream {
  readonly responses: Record<string, unknown>[] = [];
  readonly decisions: Record<string, unknown>[] = [];
  private readonly steps: Script[] = [];
  /** Answers for the decision model, by question key. Default: every message is for the agent. */
  decide: (body: Record<string, unknown>) => Record<string, string> = (body) =>
    Object.fromEntries(Object.keys(body.questions as object).map((key) => [key, "agent"]));
  /** What the model says once the queue is empty. */
  fallback: Script = () => ({ text: "ok" });
  /**
   * Answers a request before the queue does when it returns a step: for a
   * call made beside others in no fixed order, such as a session's summary
   * written while the next turn runs.
   */
  intercept: (body: Record<string, unknown>) => Step | undefined = () => undefined;
  /** Holds every decision's answer until this promise settles, so a test can see what Rally does meanwhile. */
  decisionHold: Promise<unknown> | null = null;
  /** The usage the decision model reports. */
  decisionUsage: Record<string, unknown> = { input_tokens: 50, output_tokens: 2, cost: 0.0001 };
  /**
   * Number call ids from `call_0` in every response, as an upstream that
   * numbers them per response does, so one turn can see the same id twice.
   * Default: unique across the upstream's life (`call_<response>_<position>`).
   */
  callIdsPerResponse = false;
  /**
   * The catalog's `context_length` per model id, served at `GET /model/{id}`
   * as OpenRouter serves its single-model entry. A model not here is a 404.
   */
  contextLengths: Record<string, number> = {};
  /** The model ids Rally looked up in the catalog, in order. */
  readonly modelLookups: string[] = [];
  private server: Server | null = null;
  url = "";
  private counter = 0;

  /** Queues the next model steps, in order. After the queue, the model says "ok". */
  queue(...steps: (Step | Script)[]): this {
    for (const step of steps) this.steps.push(typeof step === "function" ? step : () => step);
    return this;
  }

  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      void this.handle(request).then(
        ({ status, headers, body }) => {
          response.writeHead(status, headers);
          if (typeof body === "string") {
            response.end(body);
            return;
          }
          void (async () => {
            for await (const chunk of body) {
              if (response.destroyed) return;
              response.write(chunk);
            }
            response.end();
          })();
        },
        () => {
          response.writeHead(500);
          response.end();
        },
      );
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server?.closeAllConnections();
      this.server?.close(() => resolve());
    });
  }

  private async handle(request: IncomingMessage): Promise<{ status: number; headers: Record<string, string>; body: string | AsyncIterable<string> }> {
    if (request.method === "GET" && request.url?.startsWith("/model/")) {
      const model = decodeURIComponent(request.url.slice("/model/".length));
      this.modelLookups.push(model);
      const tokens = this.contextLengths[model];
      if (tokens === undefined) {
        return { status: 404, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: { message: `Model not found: ${model}`, code: 404 } }) };
      }
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ data: { id: model, context_length: tokens } }) };
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    if (request.url === "/decisions") {
      this.decisions.push(body);
      if (this.decisionHold) await this.decisionHold;
      const answers = Object.fromEntries(Object.entries(this.decide(body)).map(([key, choice]) => [key, { type: "choice", choice }]));
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "dec_1", model: body.model, answers, usage: this.decisionUsage }),
      };
    }
    if (request.url !== "/responses") return { status: 404, headers: {}, body: "" };
    this.responses.push(body);
    // OpenAI refuses an input with a function call that has no output, so
    // every test checks that Rally never sends one.
    const unanswered = unansweredCall(body.input);
    if (unanswered !== null) {
      return {
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { message: `No tool output found for function call ${unanswered}.`, type: "invalid_request_error", param: "input", code: null } }),
      };
    }
    const step = this.intercept(body) ?? (this.steps.shift() ?? this.fallback)(body);
    if (step.refuse) {
      const { status, code, message } = step.refuse;
      return { status, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: { code, message } }) };
    }
    return { status: 200, headers: { "content-type": "text/event-stream" }, body: this.stream(body, step) };
  }

  private async *stream(body: Record<string, unknown>, step: Step): AsyncIterable<string> {
    const id = `resp_${++this.counter}`;
    const send = (type: string, data: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const output: Record<string, unknown>[] = [];
    if (step.errorEvent) {
      yield send("error", { ...step.errorEvent });
      return;
    }
    yield send("response.created", { response: { id, model: body.model, status: "in_progress", output: [] } });
    let index = 0;
    if (step.reasoning !== undefined) {
      const item = { type: "reasoning", id: `rs_${this.counter}`, summary: [{ type: "summary_text", text: step.reasoning }] };
      output.push(item);
      yield send("response.output_item.done", { output_index: index, item });
      index += 1;
    }
    if (step.text !== undefined) {
      const itemId = `msg_${this.counter}`;
      yield send("response.output_item.added", { output_index: index, item: { type: "message", id: itemId, role: "assistant", status: "in_progress", content: [] } });
      const half = Math.ceil(step.text.length / 2);
      for (const [part, delta] of [step.text.slice(0, half), step.text.slice(half)].entries()) {
        if (part === 1 && step.holdText) await step.holdText;
        if (delta.length > 0) yield send("response.output_text.delta", { item_id: itemId, output_index: index, content_index: 0, delta });
      }
      const item = { type: "message", id: itemId, role: "assistant", status: "completed", content: [{ type: "output_text", text: step.text, annotations: [] }] };
      output.push(item);
      yield send("response.output_item.done", { output_index: index, item });
      index += 1;
    }
    for (const [position, call] of (step.calls ?? []).entries()) {
      const item = {
        type: "function_call",
        id: `fc_${this.counter}_${position}`,
        call_id: this.callIdsPerResponse ? `call_${position}` : `call_${this.counter}_${position}`,
        name: call.name,
        arguments: JSON.stringify(call.arguments ?? {}),
        status: "completed",
      };
      output.push(item);
      // As OpenAI does: the call is announced, then its arguments, then the call.
      yield send("response.output_item.added", { output_index: index, item: { ...item, arguments: "", status: "in_progress" } });
      yield send("response.function_call_arguments.delta", { item_id: item.id, output_index: index, delta: item.arguments });
      yield send("response.output_item.done", { output_index: index, item });
      index += 1;
    }
    if (step.delayMs) await new Promise((resolve) => setTimeout(resolve, step.delayMs));
    if (step.hold) await step.hold;
    if (step.cutOff) return;
    const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15, cost: step.cost ?? 0.001, ...step.usage };
    if (step.fail) {
      yield send("response.failed", { response: { id, model: body.model, status: "failed", output, error: step.fail, usage } });
    } else if (step.incomplete) {
      yield send("response.incomplete", { response: { id, model: body.model, status: "incomplete", output, incomplete_details: step.incomplete, usage } });
    } else {
      yield send("response.completed", { response: { id, model: body.model, status: "completed", output, usage } });
    }
    yield "data: [DONE]\n\n";
  }
}

/** The call id of a `function_call` in the input with no `function_call_output` for it, or null. */
function unansweredCall(input: unknown): string | null {
  if (!Array.isArray(input)) return null;
  const outputs = new Map<string, number>();
  for (const item of input as Record<string, unknown>[]) {
    if (item.type === "function_call_output") outputs.set(String(item.call_id), (outputs.get(String(item.call_id)) ?? 0) + 1);
  }
  for (const item of input as Record<string, unknown>[]) {
    if (item.type !== "function_call") continue;
    const left = outputs.get(String(item.call_id)) ?? 0;
    if (left === 0) return String(item.call_id);
    outputs.set(String(item.call_id), left - 1);
  }
  return null;
}
