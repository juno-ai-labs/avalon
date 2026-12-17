import { jsonResponse } from "../errors";
import { RallyError, UpstreamError } from "../errors";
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

  constructor(readonly streaming: boolean) {
    this.writer = streaming ? new SseWriter() : null;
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

  /** A failure after the request was accepted, sent as an `error` event. */
  async failed(error: unknown): Promise<void> {
    const rally = error instanceof UpstreamError ? error.toRallyError() : error instanceof RallyError ? error : null;
    const body = {
      type: "error",
      error: { code: rally?.code ?? "internal_error", message: rally?.message ?? "Rally failed while running this request." },
    };
    if (this.writer) await this.writer.send("error", body);
    else this.collected.push(body);
  }

  get response(): Response {
    if (!this.writer) throw new Error("A JSON sink has no streaming response.");
    return this.writer.response;
  }

  async close(): Promise<void> {
    await this.writer?.close();
  }

  json(): Response {
    return jsonResponse({ object: "list", data: this.collected });
  }
}
