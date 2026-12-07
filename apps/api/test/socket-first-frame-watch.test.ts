import { describe, expect, it } from "vitest";

import {
  judgeUnheardSockets,
  missedClientCount,
  nextFirstFrameDeadline,
  type FirstFrameWatchedSocket,
  type UnheardSocket,
} from "../src/durable-objects/socket-first-frame-watch";

const DEADLINE_MS = 1_000;
const at = (time: string): number => Date.parse(`2026-09-24T${time}Z`);

function unheard(connectionId: string, acceptedAt: string): UnheardSocket {
  return { connectionId, acceptedAt: at(acceptedAt) };
}

function open(
  connectionId: string,
  connectedAt: string,
  overrides: Partial<FirstFrameWatchedSocket> = {},
): FirstFrameWatchedSocket {
  return {
    connectionId,
    userId: "member",
    sessionId: connectionId,
    connectedAt: `2026-09-24T${connectedAt}Z`,
    subscribed: false,
    firstFrameReported: false,
    lastAutoResponseAt: null,
    ...overrides,
  };
}

describe("socket first-frame watch", () => {
  it("wakes on the earliest unheard socket's deadline", () => {
    expect(nextFirstFrameDeadline([
      unheard("b", "06:00:20.000"),
      unheard("a", "06:00:05.000"),
    ], DEADLINE_MS)).toBe(at("06:00:06.000"));
    expect(nextFirstFrameDeadline([], DEADLINE_MS)).toBeNull();
  });

  it("does not wake on a socket already held below the reset threshold", () => {
    const sockets = [unheard("held", "06:00:05.000"), unheard("fresh", "06:00:20.000")];
    expect(nextFirstFrameDeadline(sockets, DEADLINE_MS, new Set(["held"]))).toBe(at("06:00:21.000"));
    expect(nextFirstFrameDeadline(sockets.slice(0, 1), DEADLINE_MS, new Set(["held"]))).toBeNull();
  });

  describe("resetting only an object that hears no socket", () => {
    const silent = unheard("silent", "06:00:10.000");
    const late = at("06:05:00.000");
    const judge = (
      sockets: FirstFrameWatchedSocket[],
      lastSocketEventAt: number | null = null,
      now = late,
      instanceStartedAt = at("06:00:00.000"),
    ) => judgeUnheardSockets([silent], sockets, now, DEADLINE_MS, lastSocketEventAt, instanceStartedAt);

    it("counts a socket unheard past its deadline when nothing has been heard since", () => {
      expect(judge([open("silent", "06:00:10.000")])).toEqual({ missed: [silent], settled: [] });
      expect(judge([open("silent", "06:00:10.000")], null, at("06:00:10.999"))).toEqual({ missed: [], settled: [] });
    });

    // What the open-sockets-only watch could not see: the client gave up on
    // the socket inside the deadline, so it is no longer open to be read.
    it("counts it after its client has closed it", () => {
      expect(judge([])).toEqual({ missed: [silent], settled: [] });
    });

    // An eviction or an earlier reset: that instance is gone, and so is
    // everything it could have been stuck on.
    it("settles it once gone, when an earlier instance accepted it", () => {
      expect(judge([], null, late, at("06:01:00.000"))).toEqual({ missed: [], settled: [silent] });
      expect(judge([open("silent", "06:00:10.000")], null, late, at("06:01:00.000")))
        .toEqual({ missed: [silent], settled: [] });
    });

    it("lets it go once its own attachment says it spoke", () => {
      expect(judge([open("silent", "06:00:10.000", { firstFrameReported: true })]))
        .toEqual({ missed: [], settled: [silent] });
    });

    // Each signal on its own is enough to say the object still hears sockets,
    // and evidence from before the silent socket was accepted says nothing.
    it("settles it once this instance has run a socket callback since", () => {
      expect(judge([], at("06:00:10.001"))).toEqual({ missed: [], settled: [silent] });
      expect(judge([], at("06:00:10.000"))).toEqual({ missed: [silent], settled: [] });
    });

    it("settles it once the runtime has answered any socket's ping since", () => {
      const idle = open("idle", "05:00:00.000", { subscribed: true, lastAutoResponseAt: at("06:00:40.000") });
      const stale = open("stale", "05:00:00.000", { subscribed: true, lastAutoResponseAt: at("06:00:09.000") });
      expect(judge([idle]).missed).toEqual([]);
      expect(judge([open("silent", "06:00:10.000", { lastAutoResponseAt: at("06:00:10.000") })]).missed).toEqual([]);
      expect(judge([stale]).missed).toEqual([silent]);
    });

    it("settles it once a socket accepted after it has spoken", () => {
      expect(judge([open("later", "06:00:30.000", { firstFrameReported: true })]).missed).toEqual([]);
      expect(judge([open("earlier", "06:00:05.000", { subscribed: true })]).missed).toEqual([silent]);
    });
  });

  describe("counting missed clients", () => {
    const missed = [
      unheard("window", "06:00:10.000"),
      unheard("menu-bar", "06:00:10.000"),
      unheard("gone", "06:00:10.000"),
      unheard("other-device", "06:00:10.000"),
    ];

    it("counts open sockets once per session and gone ones each", () => {
      expect(missedClientCount(missed, [
        open("window", "06:00:10.000", { sessionId: "laptop" }),
        open("menu-bar", "06:00:10.000", { sessionId: "laptop" }),
        open("other-device", "06:00:10.000", { sessionId: "phone" }),
      ])).toBe(3);
    });

    it("never merges two people who share a session id", () => {
      expect(missedClientCount(missed.slice(0, 2), [
        open("window", "06:00:10.000", { userId: "a", sessionId: "development" }),
        open("menu-bar", "06:00:10.000", { userId: "b", sessionId: "development" }),
      ])).toBe(2);
    });
  });
});
