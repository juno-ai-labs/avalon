import { afterEach, expect, it } from "vitest";
import type { TurnStart } from "../src/store/types";
import { readingOrder } from "../src/room";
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

/** What the person or the agent said, without the tag Rally puts before a person's words. */
const wordsOf = (item: InputItem) => textOf(item).replace(/^<rally_author>.*<\/rally_author>\n\n/u, "");

/** The conversation the fake upstream received in its nth call. */
const messagesOf = (upstream: FakeUpstream, call: number) =>
  (upstream.responses[call]!.input as InputItem[])
    .filter((item) => (item.type ?? "message") === "message")
    .map((item) => [item.role, wordsOf(item)]);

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

  expect(messagesOf(upstream, 1)).toEqual([
    ["user", "Atlas, a line about the sea."],
    ["assistant", "The sea is wide."],
    ["user", "Atlas, and one about the moon."],
  ]);

  // A later turn loads the history from the store and reads it in the same order.
  await post([{ type: "session.input.message", author: "p_maya", content: "Atlas, which came first?", reply: "always" }]);
  expect(messagesOf(upstream, 2)).toEqual([
    ["user", "Atlas, a line about the sea."],
    ["assistant", "The sea is wide."],
    ["user", "Atlas, and one about the moon."],
    ["assistant", "The moon is bright."],
    ["user", "Atlas, which came first?"],
  ]);
});

/** A room whose first turn, Maya's, is held at the model while `during` posts; then the held answer is let go and every queued turn runs. */
async function whileMayaIsAnswered(answers: string[], during: (post: (events: Record<string, unknown>[]) => Promise<unknown>) => Promise<void>) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: { model: "deepseek/deepseek-v4.1-flash-1214", addressing: { agent_name: "Atlas" } },
      participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }, { id: "p_ana", name: "Ana" }],
    },
  });
  const post = async (events: Record<string, unknown>[]) => {
    const response = await rally.json<{ data: Event[] }>(`/v1/sessions/${created.body.id}/events`, { body: { events } });
    expect(response.status).toBe(200);
    return response.body.data;
  };
  const answering = latch();
  upstream.queue({ text: "The sea is wide.", hold: answering.promise }, ...answers.map((text) => ({ text })));
  const mayas = post([{ type: "session.input.message", author: "p_maya", content: "Atlas, a line about the sea.", reply: "always" }]);
  await until(() => upstream.responses.length === 1, "Maya's model call has started");
  await during(post);
  answering.open();
  await mayas;
  return { upstream, post };
}

it("gives a queued turn no message that waits behind it for a turn of its own", async () => {
  const { upstream, post } = await whileMayaIsAnswered(["42.", "Lima.", "Yes."], async (post) => {
    await post([{ type: "session.input.message", author: "p_theo", content: "Atlas, 6 times 7?", reply: "always" }]);
    await post([{ type: "session.input.message", author: "p_ana", content: "Atlas, the capital of Peru?", reply: "always" }]);
  });
  const theos = [
    ["user", "Atlas, a line about the sea."],
    ["assistant", "The sea is wide."],
    ["user", "Atlas, 6 times 7?"],
  ];
  const anas = [...theos, ["assistant", "42."], ["user", "Atlas, the capital of Peru?"]];
  expect(messagesOf(upstream, 1)).toEqual(theos);
  expect(messagesOf(upstream, 2)).toEqual(anas);

  // Every later turn reads each question before its own answer.
  await post([{ type: "session.input.message", author: "p_maya", content: "Atlas, all done?", reply: "always" }]);
  expect(messagesOf(upstream, 3)).toEqual([...anas, ["assistant", "Lima."], ["user", "Atlas, all done?"]]);
});

it("runs two questions from one request as two turns that each read their own", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  upstream.queue({ text: "42." }, { text: "Lima." });
  await rally.json(`/v1/sessions/${created.body.id}/events`, {
    body: {
      events: [
        { type: "session.input.message", author: "p_maya", content: "Atlas, 6 times 7?", reply: "always" },
        { type: "session.input.message", author: "p_theo", content: "Atlas, the capital of Peru?", reply: "always" },
      ],
    },
  });
  expect(messagesOf(upstream, 0)).toEqual([["user", "Atlas, 6 times 7?"]]);
  expect(messagesOf(upstream, 1)).toEqual([["user", "Atlas, 6 times 7?"], ["assistant", "42."], ["user", "Atlas, the capital of Peru?"]]);
});

it("marks what people said to each other during a turn as said to the room, and not the question being answered", async () => {
  const { upstream } = await whileMayaIsAnswered(["42."], async (post) => {
    await post([{ type: "session.input.message", author: "p_ana", content: "Theo, lunch at noon?", reply: "never" }]);
    await post([{ type: "session.input.message", author: "p_theo", content: "Atlas, 6 times 7?", reply: "always" }]);
  });
  const toRoom = (upstream.responses[1]!.input as InputItem[]).filter((item) => item.role === "user").map((item) => [wordsOf(item), textOf(item).includes('"to":"room"')]);
  expect(toRoom).toEqual([
    ["Atlas, a line about the sea.", false],
    ["Theo, lunch at noon?", true],
    ["Atlas, 6 times 7?", false],
  ]);
});

it("does not mark an answered question as said to the room when a later respond is refused for the budget", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: { model: "deepseek/deepseek-v4.1-flash-1214" },
      participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }],
      budget: { limit: 0.001 },
    },
  });
  const path = `/v1/sessions/${created.body.id}`;
  upstream.queue({ text: "42.", cost: 0.001 }, { text: "Lima." });
  await rally.json(`${path}/events`, { body: { events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, 6 times 7?", reply: "always" }] } });
  const refused = await rally.json<{ data: { item?: Record<string, unknown> }[] }>(`${path}/events`, { body: { events: [{ type: "session.input.respond" }] } });
  expect(refused.body.data[0]!.item).toMatchObject({ type: "rally:no_reply", reason: "budget_reached" });
  await rally.json(path, { body: { budget: null } });
  await rally.json(`${path}/events`, { body: { events: [{ type: "session.input.message", author: "p_theo", content: "Atlas, the capital of Peru?", reply: "always" }] } });
  expect(textOf((upstream.responses[1]!.input as InputItem[])[0])).toBe('<rally_author>{"participant_id":"p_maya","name":"Maya"}</rally_author>\n\nAtlas, 6 times 7?');
});

/** A room where Maya's turn waits on a function result and Theo's question has queued behind it. */
async function whileMayaWaits() {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: {
      agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools: [{ type: "function", name: "get_code", parameters: { type: "object", properties: {} } }] },
      participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }],
    },
  });
  const post = async (events: Record<string, unknown>[]) =>
    (await rally.json<{ data: (Event & { item?: Record<string, unknown> })[] }>(`/v1/sessions/${created.body.id}/events`, { body: { events } })).body.data;
  upstream.queue({ calls: [{ name: "get_code" }] }, { text: "heron-42." }, { text: "42." });
  const asked = await post([{ type: "session.input.message", author: "p_maya", content: "Atlas, the code?", reply: "always" }]);
  const callId = asked.find((event) => event.item?.type === "function_call")!.item!.call_id;
  const queued = await post([{ type: "session.input.message", author: "p_theo", content: "Atlas, 6 times 7?", reply: "always" }]);
  const theosTurn = queued.find((event) => event.type === "session.turn.queued")!.turn_id;
  return { upstream, post, theosTurn, result: { type: "session.input.tool_result", call_id: callId, output: "heron-42" } };
}

it("resumes a turn that waited on a tool without the question that queued meanwhile", async () => {
  const { upstream, post, result } = await whileMayaWaits();
  await post([result]);
  expect(messagesOf(upstream, 1)).toEqual([["user", "Atlas, the code?"]]);
  expect(messagesOf(upstream, 2)).toEqual([["user", "Atlas, the code?"], ["assistant", "heron-42."], ["user", "Atlas, 6 times 7?"]]);
});

it("reads a message between people that a respond in the same request starts a turn on", async () => {
  const { upstream, post, result } = await whileMayaWaits();
  await post([result, { type: "session.input.message", id: "lunch", author: "p_theo", content: "Maya, lunch at noon?", reply: "never" }, { type: "session.input.respond" }]);
  expect(messagesOf(upstream, 1).map(([, words]) => words)).toContain("Maya, lunch at noon?");
});

it("reads a question whose queued turn the same request cancels, since no turn will answer it", async () => {
  const { upstream, post, theosTurn, result } = await whileMayaWaits();
  await post([{ type: "session.input.cancel", turn_id: theosTurn }, result]);
  expect(messagesOf(upstream, 1).map(([, words]) => words)).toContain("Atlas, 6 times 7?");
});

it("leaves a message said to the people where it was read when a later respond starts a turn on it", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  const post = async (events: Record<string, unknown>[]) =>
    (await rally.json<{ data: (Event & { item?: Record<string, unknown> })[] }>(`/v1/sessions/${created.body.id}/events`, { body: { events } })).body.data;
  const chat = (await post([{ type: "session.input.message", author: "p_theo", content: "Maya, lunch at noon?", reply: "never" }]))[0]!.item!;
  const answering = latch();
  upstream.queue({ text: "The sea is wide.", hold: answering.promise }, { text: "42." }, { text: "Noon works." });
  const mayas = post([{ type: "session.input.message", author: "p_maya", content: "Atlas, a line about the sea.", reply: "always" }]);
  await until(() => upstream.responses.length === 1, "Maya's model call has started");
  await post([{ type: "session.input.message", author: "p_theo", content: "Atlas, 6 times 7?", reply: "always" }]);
  await post([{ type: "session.input.respond", message_id: chat.id }]);
  answering.open();
  await mayas;
  const read = [["user", "Maya, lunch at noon?"], ["user", "Atlas, a line about the sea."], ["assistant", "The sea is wide."], ["user", "Atlas, 6 times 7?"]];
  expect(messagesOf(upstream, 1)).toEqual(read);
  // The respond's own turn reads the message it answers last, and later turns read it where it was.
  expect(messagesOf(upstream, 2)).toEqual([...read.slice(1), ["assistant", "42."], ["user", "Maya, lunch at noon?"]]);
  // Nor is it marked as said to the room there, or the model declines to answer it.
  const theo = (marker: string) => `<rally_author>{"participant_id":"p_theo","name":"Theo"${marker}}</rally_author>\n\nMaya, lunch at noon?`;
  expect(textOf((upstream.responses[1]!.input as InputItem[])[0])).toBe(theo(',"to":"room"'));
  expect(textOf((upstream.responses[2]!.input as InputItem[]).at(-1))).toBe(theo(""));
  upstream.queue({ text: "Done." });
  await post([{ type: "session.input.message", author: "p_maya", content: "Atlas, thanks.", reply: "always" }]);
  expect(messagesOf(upstream, 3)).toEqual([...read, ["assistant", "42."], ["assistant", "Noon works."], ["user", "Atlas, thanks."]]);
});

it("keeps a question whose turn was cancelled where other turns read it when a later respond answers it", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_ana", name: "Ana" }, { id: "p_theo", name: "Theo" }] },
  });
  const post = async (events: Record<string, unknown>[]) =>
    (await rally.json<{ data: (Event & { item?: Record<string, unknown> })[] }>(`/v1/sessions/${created.body.id}/events`, { body: { events } })).body.data;
  const ask = (author: string, content: string) => post([{ type: "session.input.message", author, content, reply: "always" }]);
  const sea = latch();
  const sum = latch();
  upstream.queue({ text: "The sea is wide.", hold: sea.promise }, { text: "42.", hold: sum.promise }, { text: "Oslo." }, { text: "At seven." }, { text: "Bye." });
  const mayas = ask("p_maya", "Atlas, a line about the sea.");
  await until(() => upstream.responses.length === 1, "Maya's model call has started");
  const anas = await ask("p_ana", "Atlas, when is dinner?");
  await post([{ type: "session.input.cancel", turn_id: anas.find((event) => event.type === "session.turn.queued")!.turn_id }]);
  sea.open();
  await mayas;
  const theos = ask("p_theo", "Atlas, 6 times 7?");
  await until(() => upstream.responses.length === 2, "Theo's model call has started");
  await ask("p_maya", "Atlas, the capital of Norway?");
  await post([{ type: "session.input.respond", message_id: anas.find((event) => event.item)!.item!.id }]);
  sum.open();
  await theos;
  await ask("p_theo", "Atlas, bye.");
  const sung = [["user", "Atlas, a line about the sea."], ["assistant", "The sea is wide."]];
  const dinner = ["user", "Atlas, when is dinner?"];
  const rest = [["user", "Atlas, 6 times 7?"], ["assistant", "42."], ["user", "Atlas, the capital of Norway?"]];
  expect(messagesOf(upstream, 2)).toEqual([...sung, dinner, ...rest]);
  expect(messagesOf(upstream, 3)).toEqual([...sung, ...rest, ["assistant", "Oslo."], dinner]);
  expect(messagesOf(upstream, 4)).toEqual([...sung, dinner, ...rest, ["assistant", "Oslo."], ["assistant", "At seven."], ["user", "Atlas, bye."]]);
});

const said = (id: string, sequence: number, more: Record<string, unknown> = {}) => ({ type: "message", role: "user", id, sequence, turn_id: null, ...more });
const replied = (id: string, sequence: number, turn: string | null, more: Record<string, unknown> = {}) => ({ type: "message", role: "assistant", id, sequence, turn_id: turn, ...more });
const started = (turnId: string, messageId: string, messageSequence: number, sequence: number): TurnStart => ({ turnId, messageId, messageSequence, sequence });

it("keeps steers requeued as one turn together, out of the turn ahead and after its answer", () => {
  // Maya's s1 and s2 joined her turn too late, while Theo's q waited; the requeued turn records only s2.
  const items = [said("m1", 1), said("q", 3), said("s1", 4, { delivery: "steer" }), said("s2", 5, { delivery: "steer" }), replied("a1", 6, "t1")];
  const requeued = [{ messageId: "s1", turnId: "t3" }, { messageId: "s2", turnId: "t3" }];
  const ids = (list: { id: string }[]) => list.map((item) => item.id);
  const theos = [started("t1", "m1", 1, 2), started("t2", "q", 3, 9)];
  expect(ids(readingOrder(items, { turnStarts: theos, requeued, queued: [{ turnId: "t3", messageId: "s2", messageSequence: 4 }], turn: { id: "t2", messageId: "q" } }))).toEqual(["m1", "a1", "q"]);
  expect(ids(readingOrder([...items, replied("aq", 10, "t2")], { turnStarts: [...theos, started("t3", "s2", 4, 11)], requeued, queued: [], turn: { id: "t3", messageId: "s2" } }))).toEqual(["m1", "a1", "q", "aq", "s1", "s2"]);
});

it("keeps an imported question before its imported answer when a respond names it", () => {
  const items = [said("i0", 1, { imported: true }), replied("ia", 2, null, { imported: true }), said("m1", 3), replied("a1", 5, "t1")];
  const ids = (list: { id: string }[]) => list.map((item) => item.id);
  const maya = started("t1", "m1", 3, 4);
  const respond = started("t2", "i0", 5, 6);
  const later = { id: "t3", messageId: null };
  expect(ids(readingOrder(items, { turnStarts: [maya], requeued: [], queued: [respond], turn: later }))).toEqual(["i0", "ia", "m1", "a1"]);
  expect(ids(readingOrder(items, { turnStarts: [maya, respond], requeued: [], queued: [], turn: later }))).toEqual(["i0", "ia", "m1", "a1"]);
});

it("leaves unfinished tool work last for a respond that picks up an interrupted turn, and keeps a steer after the question", () => {
  const ids = (list: { id: string }[]) => list.map((item) => item.id);
  const call = { type: "function_call", id: "c", call_id: "c", turn_id: "t1" };
  const output = { type: "function_call_output", id: "o", call_id: "c", turn_id: "t1" };
  const respond = { turnStarts: [started("t1", "m1", 1, 2), started("t2", "m1", 4, 5)], requeued: [], queued: [], turn: { id: "t2", messageId: "m1" } };
  expect(ids(readingOrder([said("m1", 1), { ...call, sequence: 3 }, { ...output, sequence: 4 }], respond))).toEqual(["m1", "c", "o"]);
  expect(ids(readingOrder([said("m1", 1), replied("a1", 3, "t1"), said("s", 6, { delivery: "steer" }), replied("a2", 7, "t2")], respond))).toEqual(["a1", "m1", "s", "a2"]);
});
