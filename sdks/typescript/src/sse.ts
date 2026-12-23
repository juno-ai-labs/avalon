import { StreamError } from "./error.js";

/** One server-sent event: its `event` field, when it had one, and its joined `data` lines. */
export interface ServerSentEvent {
  event: string | null;
  data: string;
}

/**
 * Reads a `text/event-stream` body into events, following the HTML standard's
 * parsing rules: lines end in `\n`, `\r\n` or `\r`; a blank line ends an event;
 * several `data` lines join with `\n`; a line starting with `:` is a comment;
 * one space after the colon is dropped. Bytes are decoded as a stream, so a
 * character split across two chunks arrives whole.
 */
export async function* readServerSentEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerSentEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new EventParser();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      yield* parser.push(decoder.decode(value, { stream: true }));
    }
    yield* parser.push(decoder.decode());
    // The standard drops an event with no closing blank line. Rally ends every
    // event with one, so a body that stops inside an event was cut short.
    if (parser.midEvent) throw new StreamError("The stream ended in the middle of an event.");
  } finally {
    // Stops the download when the caller leaves the loop early.
    await reader.cancel().catch(() => undefined);
  }
}

/** The line-level state of the parser, exposed for tests that feed it text directly. */
export class EventParser {
  private buffer = "";
  /** A `\r` ended the last chunk, so a `\n` opening the next one belongs to it. */
  private pendingCarriageReturn = false;
  private event: string | null = null;
  private data: string[] = [];

  /** True when the text so far stops inside an event: a partial line, or fields with no closing blank line. */
  get midEvent(): boolean {
    return this.buffer !== "" || this.event !== null || this.data.length > 0;
  }

  *push(text: string): Generator<ServerSentEvent> {
    // An empty chunk must not clear a pending `\r`, or the `\n` after it reads as a blank line.
    if (text === "") return;
    let chunk = text;
    if (this.pendingCarriageReturn && chunk.startsWith("\n")) chunk = chunk.slice(1);
    this.pendingCarriageReturn = false;
    this.buffer += chunk;
    for (;;) {
      const match = /\r\n|\r|\n/u.exec(this.buffer);
      if (!match) return;
      // A lone `\r` at the very end may be the first half of `\r\n`.
      if (match[0] === "\r" && match.index === this.buffer.length - 1) this.pendingCarriageReturn = true;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const event = this.line(line);
      if (event) yield event;
    }
  }

  private line(line: string): ServerSentEvent | null {
    if (line === "") {
      if (this.data.length === 0) {
        this.event = null;
        return null;
      }
      const event = { event: this.event, data: this.data.join("\n") };
      this.event = null;
      this.data = [];
      return event;
    }
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") this.event = value;
    else if (field === "data") this.data.push(value);
    // `id` and `retry` steer browser reconnection, which a request stream does not do.
    return null;
  }
}
