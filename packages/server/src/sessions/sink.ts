import { failureBody, jsonResponse } from "../errors";
import { SseWriter } from "../sse";
import type { StoredEvent } from "../store/types";

/**
 * Where an events request's events go: as they happen over server-sent
 * events, or together as JSON when the request ends. Live events (item
 * starts, text deltas) are not stored and are sent only when streaming.
 */
export class EventSink {
  private readonly writer: SseWriter | null;
  private readonly collected: Record<string, unknown>[] = [];
  private readonly unfinished: Promise<unknown>[] = [];

  /** `signal` is the request's: once the caller has gone, a send no longer waits for them. */
  constructor(readonly streaming: boolean, signal?: AbortSignal) {
    this.writer = streaming ? new SseWriter(signal) : null;
  }

  async stored(events: readonly StoredEvent[]): Promise<void> {
    for (const event of events) {
      if (this.writer) await this.writer.send(event.type, event);
      else this.collected.push(event);
    }
  }

  async live(type: string, data: Record<string, unknown>): Promise<void> {
    if (this.writer) await this.writer.send(type, { type, ...data });
  }

  /** A failure after the request was accepted, sent as an `error` event; an unexpected one is logged. */
  async failed(error: unknown): Promise<void> {
    const body = { type: "error", error: failureBody(error, "Rally failed while running this request.") };
    if (this.writer) await this.writer.send("error", body);
    else this.collected.push(body);
  }

  /** Work the response must outlast, though nothing it does is sent. */
  keepOpen(work: Promise<unknown>): void {
    this.unfinished.push(work);
  }

  get response(): Response {
    if (!this.writer) throw new Error("A JSON sink has no streaming response.");
    return this.writer.response;
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.unfinished);
    await this.writer?.close();
  }

  async json(): Promise<Response> {
    await Promise.allSettled(this.unfinished);
    return jsonResponse({ object: "list", data: this.collected });
  }
}
