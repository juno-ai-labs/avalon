import { describe, expect, it } from "vitest";
import type { ServerSentEvent } from "../../src/sse";
import { EventParser, readServerSentEvents } from "../../src/sse";

function parse(chunks: readonly string[]): ServerSentEvent[] {
  const parser = new EventParser();
  return chunks.flatMap((chunk) => [...parser.push(chunk)]);
}

function bytes(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function read(body: ReadableStream<Uint8Array>): Promise<ServerSentEvent[]> {
  const events: ServerSentEvent[] = [];
  for await (const event of readServerSentEvents(body)) events.push(event);
  return events;
}

const TWO_EVENTS = 'event: response.output_text.delta\ndata: {"delta":"Hel"}\n\nevent: response.output_text.delta\ndata: {"delta":"lo"}\n\n';

describe("the server-sent events parser", () => {
  it("reads every event the same way wherever the chunks split", () => {
    for (let cut = 0; cut <= TWO_EVENTS.length; cut += 1) {
      expect(parse([TWO_EVENTS.slice(0, cut), TWO_EVENTS.slice(cut)])).toEqual([
        { event: "response.output_text.delta", data: '{"delta":"Hel"}' },
        { event: "response.output_text.delta", data: '{"delta":"lo"}' },
      ]);
    }
  });

  it("joins several data lines with a newline", () => {
    expect(parse(["data: first\ndata: second\ndata:\n\n"])).toEqual([{ event: null, data: "first\nsecond\n" }]);
  });

  it("accepts CRLF and CR line endings, including a CRLF split across chunks", () => {
    expect(parse(["event: a\r\ndata: 1\r", "\n\r\nevent: b\rdata: 2\r\r"])).toEqual([
      { event: "a", data: "1" },
      { event: "b", data: "2" },
    ]);
    expect(parse(["data: a\r", "", "\ndata: b\r\n\r\n"])).toEqual([{ event: null, data: "a\nb" }]);
  });

  it("skips comments, drops one leading space only, and ignores id and retry", () => {
    expect(parse([": keep-alive\nid: 7\nretry: 10\nevent:tight\ndata:  two spaces\n\n"])).toEqual([{ event: "tight", data: " two spaces" }]);
  });

  it("does not carry an event name into the next event, and dispatches nothing for a block without data", () => {
    expect(parse(["event: lonely\n\ndata: plain\n\n"])).toEqual([{ event: null, data: "plain" }]);
  });

  it("decodes a character split across two byte chunks", async () => {
    const encoded = new TextEncoder().encode("data: café ☕\n\n");
    const cut = encoded.indexOf(0xe2) + 1;
    expect(await read(bytes([encoded.slice(0, cut), encoded.slice(cut)]))).toEqual([{ event: null, data: "café ☕" }]);
  });

  it("raises after the whole events when the body stops inside an event", async () => {
    const encoder = new TextEncoder();
    for (const tail of ["data: cut off", "data: cut off\n", "event: done\n", "da"]) {
      const events: ServerSentEvent[] = [];
      const error = await (async () => {
        for await (const event of readServerSentEvents(bytes([encoder.encode(`data: whole\n\n${tail}`)]))) events.push(event);
      })().then(() => null, (thrown: unknown) => thrown);
      expect(events).toEqual([{ event: null, data: "whole" }]);
      expect(error).toMatchObject({ name: "StreamError", status: null, message: "The stream ended in the middle of an event." });
    }
  });

  it("ends cleanly after a closing blank line, a trailing blank line or a whole comment", async () => {
    const encoder = new TextEncoder();
    expect(await read(bytes([encoder.encode("data: a\n\n\n: bye\n")]))).toEqual([{ event: null, data: "a" }]);
  });
});
