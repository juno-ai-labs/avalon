import { describe, expect, it } from "vitest";
import { readSse } from "../src/sse";
import type { SseEvent } from "../src/sse";

/**
 * Both line endings, mixed in one boundary, a comment, a multi-line event, a
 * character that is several bytes, and a last event with no blank line after it.
 */
const STREAM = new TextEncoder().encode(
  ": keep-alive\n\n" +
    "event: response.created\ndata: {\"id\":\"resp_1\"}\r\n\r\n" +
    "data: first line\r\ndata: second line\n\r\n" +
    "event: delta\ndata: caf\u00e9 \u{1f600}\r\n\n" +
    "data: last, unterminated",
);

const EXPECTED: SseEvent[] = [
  { event: "response.created", data: "{\"id\":\"resp_1\"}" },
  { event: null, data: "first line\nsecond line" },
  { event: "delta", data: "caf\u00e9 \u{1f600}" },
  { event: null, data: "last, unterminated" },
];

async function parse(cuts: number[]): Promise<SseEvent[]> {
  const bounds = [0, ...cuts, STREAM.length];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 1; index < bounds.length; index += 1) controller.enqueue(STREAM.slice(bounds[index - 1], bounds[index]));
      controller.close();
    },
  });
  const events: SseEvent[] = [];
  for await (const event of readSse(body)) events.push(event);
  return events;
}

describe("readSse", () => {
  it("reads the same events however the stream is cut into two or three chunks, including inside a \\r\\n\\r\\n", async () => {
    expect(await parse([])).toEqual(EXPECTED);
    for (let first = 1; first < STREAM.length; first += 1) {
      expect(await parse([first]), `cut at ${first}`).toEqual(EXPECTED);
      for (let second = first + 1; second < STREAM.length; second += 1) {
        expect(await parse([first, second]), `cuts at ${first}, ${second}`).toEqual(EXPECTED);
      }
    }
  });

  it("reads the same events from a stream sent one byte at a time", async () => {
    expect(await parse(Array.from({ length: STREAM.length - 1 }, (_, index) => index + 1))).toEqual(EXPECTED);
  });
});
