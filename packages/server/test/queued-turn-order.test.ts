import { afterEach, expect, it } from "vitest";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

type Event = Record<string, unknown> & { type: string; turn_id?: string | null };
type InputItem = { type?: string; role?: string; content?: unknown };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

const textOf = (item: InputItem | undefined): string =>
  typeof item?.content === "string"
    ? item.content
    : Array.isArray(item?.content)
      ? item.content.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : "")).join("")
      : "";

it("reads a message sent during an earlier turn after that turn's answer, in its own turn and every later one", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: { model: "deepseek/deepseek-v4.1-flash-1214", addressing: { agent_name: "Atlas" } },
      participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }],
    },
  });
  const post = (events: Record<string, unknown>[]) =>
    rally.json<{ data: Event[] }>(`/v1/sessions/${created.body.id}/events`, { body: { events } });

  // Maya's answer is held until Theo has spoken, so his message is stored
  // before her answer, and his turn queues behind hers.
  const answering = latch();
  upstream.queue({ text: "The sea is wide.", hold: answering.promise }, { text: "The moon is bright." }, { text: "The sea came first." });
  const mayas = post([{ type: "session.input.message", author: "p_maya", content: "Atlas, a line about the sea.", reply: "always" }]);
  await until(() => upstream.responses.length === 1, "Maya's model call has started");
  const theos = await post([{ type: "session.input.message", author: "p_theo", content: "Atlas, and one about the moon.", reply: "always" }]);
  expect(theos.body.data.at(-1)?.type).toBe("session.turn.queued");
  answering.open();
  const carried = (await mayas).body.data;
  expect(carried.filter((event) => event.type === "session.turn.completed")).toHaveLength(2);

  const messagesOf = (call: number) =>
    (upstream.responses[call]!.input as InputItem[])
      .filter((item) => (item.type ?? "message") === "message")
      .map((item) => [item.role, textOf(item).split("\n")[0]]);
  expect(messagesOf(1)).toEqual([
    ["user", "Atlas, a line about the sea."],
    ["assistant", "The sea is wide."],
    ["user", "Atlas, and one about the moon."],
  ]);

  // A later turn loads the history from the store and reads it in the same order.
  await post([{ type: "session.input.message", author: "p_maya", content: "Atlas, which came first?", reply: "always" }]);
  expect(messagesOf(2)).toEqual([
    ["user", "Atlas, a line about the sea."],
    ["assistant", "The sea is wide."],
    ["user", "Atlas, and one about the moon."],
    ["assistant", "The moon is bright."],
    ["user", "Atlas, which came first?"],
  ]);
});
