import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { RoomUpdate } from "@/lib/chat";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
let server: ChildProcessWithoutNullStreams;

/**
 * The route handlers run here as Next runs them: a Request in, a Response
 * out. Rally behind them is the real server with a scripted model.
 */
beforeAll(async () => {
  server = spawn("pnpm", ["--silent", "--filter", "@rally/server", "sdk-test-server"], { cwd: repoRoot });
  const first = await new Promise<string>((resolve, reject) => {
    createInterface({ input: server.stdout }).once("line", resolve);
    server.once("exit", (code) => reject(new Error(`sdk-test-server exited with ${code}`)));
  });
  const { url, apiKey } = JSON.parse(first) as { url: string; apiKey: string };
  process.env.RALLY_BASE_URL = url;
  process.env.RALLY_API_KEY = apiKey;
  process.env.RALLY_MODEL = "m";
}, 60_000);

afterAll(() => {
  server.stdin.end();
});

const post = (body: unknown) =>
  new Request("http://app.test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const room = (roomId: string) => ({ params: Promise.resolve({ roomId }) });

it("lets two people and the agent talk in one room, each reading the same log", async () => {
  const rooms = await import("@/app/api/rooms/route");
  const participants = await import("@/app/api/rooms/[roomId]/participants/route");
  const messages = await import("@/app/api/rooms/[roomId]/messages/route");
  const events = await import("@/app/api/rooms/[roomId]/events/route");

  const { roomId } = (await (await rooms.POST()).json()) as { roomId: string };
  const maya = (await (await participants.POST(post({ name: "Maya" }), room(roomId))).json()) as { participantId: string };
  const theo = (await (await participants.POST(post({ name: "Theo" }), room(roomId))).json()) as { participantId: string };

  expect((await messages.POST(post({ participantId: maya.participantId, text: "Lunch at noon? (people)" }), room(roomId))).status).toBe(204);
  expect((await messages.POST(post({ participantId: theo.participantId, text: "Atlas, any ideas?" }), room(roomId))).status).toBe(204);

  const read = async (after: number) =>
    (await (await events.GET(new Request(`http://app.test/?after=${after}`), room(roomId))).json()) as RoomUpdate;
  const all = await read(0);
  expect(all.messages.map(({ speaker, text, toRoom }) => ({ speaker, text, toRoom }))).toEqual([
    { speaker: "Maya", text: "Lunch at noon? (people)", toRoom: true },
    { speaker: "Theo", text: "Atlas, any ideas?", toRoom: false },
    { speaker: "Atlas", text: "Echo: Atlas, any ideas?", toRoom: false },
  ]);
  expect(all.busy).toBe(false);

  // A browser that has read everything gets nothing back, and keeps its place.
  expect(await read(all.after)).toEqual({ messages: [], after: all.after, busy: false });
}, 60_000);

it("names the failure when a room does not exist", async () => {
  const events = await import("@/app/api/rooms/[roomId]/events/route");
  const response = await events.GET(new Request("http://app.test/?after=0"), room("sess_missing"));
  expect(response.status).toBe(404);
});

it("runs a function call as the person it acts for, even inside another person's post", async () => {
  const rooms = await import("@/app/api/rooms/route");
  const participants = await import("@/app/api/rooms/[roomId]/participants/route");
  const messages = await import("@/app/api/rooms/[roomId]/messages/route");
  const events = await import("@/app/api/rooms/[roomId]/events/route");
  const read = async () =>
    (await (await events.GET(new Request("http://app.test/?after=0"), room(roomId))).json()) as RoomUpdate;

  const { roomId } = (await (await rooms.POST()).json()) as { roomId: string };
  const maya = (await (await participants.POST(post({ name: "Maya" }), room(roomId))).json()) as { participantId: string };
  const theo = (await (await participants.POST(post({ name: "Theo" }), room(roomId))).json()) as { participantId: string };

  // The test server's model takes 1.5 seconds on a message saying `slow`, and
  // calls a tool on one saying `call <tool>`. Theo asks while Maya's turn
  // runs, so his turn queues and runs inside Maya's post.
  const mayas = messages.POST(post({ participantId: maya.participantId, text: "Atlas, slow" }), room(roomId));
  while (!(await read()).busy) await new Promise((resolve) => setTimeout(resolve, 20));
  const theos = await messages.POST(post({ participantId: theo.participantId, text: "Atlas, call next_meeting" }), room(roomId));
  expect(theos.status).toBe(204);
  expect((await mayas).status).toBe(204);

  const all = await read();
  expect(all.messages.map(({ speaker, text }) => ({ speaker, text }))).toEqual([
    { speaker: "Maya", text: "Atlas, slow" },
    { speaker: "Theo", text: "Atlas, call next_meeting" },
    { speaker: "Atlas", text: "Echo: Atlas, slow" },
    { speaker: "Atlas", text: "Result: 1:1 with Sam at 16:00" },
  ]);
}, 60_000);
