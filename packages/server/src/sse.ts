/** One server-sent event as the upstream wrote it. */
export interface SseEvent {
  event: string | null;
  data: string;
}

/** An event's end: a blank line, in any of the line endings the format allows. */
const BOUNDARY = /\r?\n\r?\n/u;
/** The longest boundary less one: how much of the text before a chunk can begin a boundary that ends in it. */
const CARRY = 3;

/**
 * Reads a text/event-stream body into events, one per blank-line-terminated
 * block. An event's chunks are kept as they arrive and joined once, at its
 * boundary, and each chunk is searched only with the few characters before
 * it, so a large event costs time in proportion to its length rather than to
 * its length times its number of chunks.
 */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
  // Its own copy: a global expression keeps its position, and this generator yields mid-scan.
  const boundary = new RegExp(BOUNDARY.source, "gu");
  let pending: string[] = [];
  /** The last few characters of the pending text. */
  let tail = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const window = tail + value;
      pending.push(value);
      boundary.lastIndex = 0;
      const first = boundary.exec(window);
      if (!first) {
        tail = window.slice(-CARRY);
        continue;
      }
      const text = pending.join("");
      let start = 0;
      // The window ends where the text does, so its first match maps back by
      // their difference; nothing before it can hold one, or it was found then.
      boundary.lastIndex = text.length - window.length + first.index;
      for (let match = boundary.exec(text); match; match = boundary.exec(text)) {
        const event = parseBlock(text.slice(start, match.index));
        start = match.index + match[0].length;
        if (event) yield event;
      }
      const rest = text.slice(start);
      pending = rest === "" ? [] : [rest];
      tail = rest.slice(-CARRY);
    }
    const last = parseBlock(pending.join(""));
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

function parseBlock(block: string): SseEvent | null {
  let event: string | null = null;
  const data: string[] = [];
  for (const line of block.split(/\r?\n/u)) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /u, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length === 0) return null;
  return { event, data: data.join("\n") };
}

/**
 * A writer for a text/event-stream response. Once `signal` aborts (the caller
 * went away) a send returns at once, even one waiting for the caller to read,
 * so the work behind the stream can finish without anyone reading it.
 */
export class SseWriter {
  readonly response: Response;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private readonly encoder = new TextEncoder();
  private readonly gone: Promise<void>;
  private closed = false;

  constructor(signal?: AbortSignal) {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    this.writer = writable.getWriter();
    this.response = new Response(readable, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
    this.gone = new Promise((resolve) => {
      if (!signal) return;
      const onAbort = () => {
        this.closed = true;
        resolve();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async send(event: string, data: unknown): Promise<void> {
    if (this.closed) return;
    const written = this.writer.write(this.encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => {
      // The caller went away. The turn notices through its abort signal.
      this.closed = true;
    });
    await Promise.race([written, this.gone]);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    // A close that fails was already closed by the reader.
    await Promise.race([this.writer.close().catch(() => undefined), this.gone]);
  }
}
