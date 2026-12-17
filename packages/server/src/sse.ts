/** One server-sent event as the upstream wrote it. */
export interface SseEvent {
  event: string | null;
  data: string;
}

/** Reads a text/event-stream body into events, one per blank-line-terminated block. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      for (;;) {
        const boundary = findBoundary(buffer);
        if (boundary === null) break;
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const event = parseBlock(block);
        if (event) yield event;
      }
    }
    const tail = parseBlock(buffer);
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

function findBoundary(buffer: string): { index: number; length: number } | null {
  const match = /\r?\n\r?\n/u.exec(buffer);
  return match ? { index: match.index, length: match[0].length } : null;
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
