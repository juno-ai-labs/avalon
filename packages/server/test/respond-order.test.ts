import { afterEach, expect, it } from "vitest";
import { encodeCompaction } from "../src/compaction-codec";
import type { RallyServerConfig } from "../src/config";
import { startRally } from "./helpers/rally";
import { latch, until } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

// What the turn a `session.input.respond` starts reads, and in what order
// (docs/rally-server.md, "A request on a session").

type Item = Record<string, unknown>;
type Event = Item & { type: string; item?: Item };

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

async function room(session: Item = {}, config: Partial<RallyServerConfig> = {}) {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream, config });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const tools = [{ type: "function", name: "look_up", parameters: { type: "object", properties: {} } }];
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { ...session, agent: { model: "deepseek/deepseek-v4.1-flash-1214", tools }, participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }] },
  });
  expect(created.status).toBe(200);
  const send = (events: Item[]) => rally.json<{ data: Event[]; error?: Item }>(`/v1/sessions/${created.body.id}/events`, { body: { events } });
  const post = async (...events: Item[]) => (await send(events)).body.data;
  /** The nth model call's input: a message's words without the author tag, any other item's type. */
  const read = (call: number) =>
    (upstream.responses[call]!.input as Item[]).map((item) =>
      item.role === undefined
        ? item.type
        : (typeof item.content === "string" ? item.content : (item.content as { text: string }[]).map((part) => part.text).join("")).replace(/^<rally_author>.*<\/rally_author>\n\n/u, ""));
  return { upstream, send, post, read };
}

const say = (author: string, content: string, reply = "always") => ({ type: "session.input.message", author, content, reply });
const idOf = (events: Event[]) => events.find((event) => event.item?.role === "user")!.item!.id;
const callOf = (events: Event[]) => events.find((event) => event.item?.type === "function_call")!.item!.call_id;

it("answers the message before a bare respond, not one sent after it in the same request", async () => {
  const { post, read } = await room();
  const chat = await post(say("p_theo", "Maya, lunch at noon?", "never"));
  const events = await post({ type: "session.input.respond" }, say("p_maya", "Atlas, 6 times 7?"));
  expect(events.filter((event) => event.type === "session.turn.created").map((event) => event.message_id)).toEqual([idOf(chat), idOf(events)]);
  expect(read(0)).toEqual(["Maya, lunch at noon?"]);
  expect(read(1)).toEqual(["Maya, lunch at noon?", "ok", "Atlas, 6 times 7?"]);
});

it("reads a steer last when a respond names it straight after it joined", async () => {
  const { post, read, upstream } = await room();
  const answering = latch();
  upstream.queue({ text: "One.", hold: answering.promise }, { text: "Two." });
  const first = post(say("p_maya", "Atlas, count."));
  await until(() => upstream.responses.length === 1, "Maya's turn called the model");
  const steer = await post({ ...say("p_maya", "Go on."), delivery: "steer" });
  await post({ type: "session.input.respond", message_id: idOf(steer) });
  answering.open();
  await first;
  expect(read(1)).toEqual(["Atlas, count.", "One.", "Go on."]);
  expect(read(2)).toEqual(["Atlas, count.", "One.", "Two.", "Go on."]);
});

it("reads a steer its respond answers though the steer's own turn, queued when the turn it joined failed, still waits", async () => {
  const { post, read, upstream } = await room();
  const answering = latch();
  upstream.queue({ text: "One.", hold: answering.promise, fail: { code: "server_error", message: "The provider fell over." } });
  const first = post(say("p_maya", "Atlas, count."));
  await until(() => upstream.responses.length === 1, "Maya's turn called the model");
  const steer = await post({ ...say("p_maya", "Go on."), delivery: "steer" });
  await post({ type: "session.input.respond", message_id: idOf(steer) });
  answering.open();
  await first;
  expect(upstream.responses).toHaveLength(3);
  expect(read(1)).toEqual(["Atlas, count.", "One.", "Go on."]);
});

it("reads the message it answers after another person's cancelled tool work, and its own tool work after its message", async () => {
  const { post, read, upstream } = await room();
  const chat = await post(say("p_theo", "Maya, lunch at noon?", "never"));
  upstream.queue({ calls: [{ name: "look_up" }] });
  const mayas = await post(say("p_maya", "Atlas, look it up."));
  await post({ type: "session.input.cancel" });
  await post({ type: "session.input.respond", message_id: idOf(chat) });
  expect(read(1)).toEqual(["Atlas, look it up.", "function_call", "function_call_output", "Maya, lunch at noon?"]);

  upstream.queue({ calls: [{ name: "look_up" }] });
  const again = await post(say("p_theo", "Atlas, look again."));
  await post({ type: "session.input.cancel" });
  await post({ type: "session.input.respond", message_id: idOf(again) });
  expect(read(3).slice(-3)).toEqual(["Atlas, look again.", "function_call", "function_call_output"]);
  expect(idOf(mayas)).not.toBe(idOf(again));
});

it("keeps a refused call last for a respond on the message it was made for", async () => {
  const { post, read, upstream } = await room();
  // The refusal ends inside the turn, whose next call then fails: the turn's work is all there is.
  upstream.queue({ calls: [{ name: "no_such_tool" }] }, { refuse: { status: 400, code: "bad", message: "No." } });
  const asked = await post(say("p_maya", "Atlas, look it up."));
  expect(asked.map((event) => event.item?.type)).toContain("rally:refused_call");
  await post({ type: "session.input.respond" });
  expect(read(2)).toEqual(["Atlas, look it up.", "function_call", "function_call_output"]);
});

it("does not start the input with a function call when a respond answers the first message again", async () => {
  const { post, read, upstream } = await room();
  upstream.queue({ calls: [{ name: "look_up" }] }, { text: "Heron." });
  const asked = await post(say("p_maya", "Atlas, look it up."));
  await post({ type: "session.input.tool_result", call_id: callOf(asked), output: "heron" });
  await post({ type: "session.input.respond" });
  expect(read(2)).toEqual(["Atlas, look it up.", "function_call", "function_call_output", "Heron.", "Atlas, look it up."]);
});

it("does not start the input with a function call when a respond answers the first message after a summary", async () => {
  const asked = { type: "message", role: "user", id: "msg_look", author: "p_maya", content: "Atlas, look it up." };
  const work = [
    { type: "function_call", call_id: "call_1", name: "look_up", arguments: "{}" },
    { type: "function_call_output", call_id: "call_1", output: "heron" },
  ];
  const heron = { type: "message", role: "assistant", content: "Heron." };
  const summary = { type: "compaction", encrypted_content: encodeCompaction("They spoke of birds.") };
  const earlier = { type: "message", role: "user", id: "msg_birds", author: "p_theo", content: "Atlas, on birds." };
  for (const items of [[summary, asked, ...work, heron], [earlier, heron, summary, asked, ...work, heron]]) {
    const { post, read } = await room({ items });
    await post({ type: "session.input.respond" });
    expect(read(0)).toEqual(["Atlas, look it up.", "function_call", "function_call_output", "Heron.", "Atlas, look it up."]);
  }
});

it("sends the same instructions to a respond on the only message said to the room as to the next turn", async () => {
  const { post, upstream } = await room();
  await post(say("p_theo", "Maya, lunch at noon?", "never"));
  await post({ type: "session.input.respond" });
  await post(say("p_maya", "Atlas, thanks."));
  expect(upstream.responses[0]!.instructions).toMatch(/"to": ?"room"/u);
  expect(upstream.responses[0]!.instructions).toBe(upstream.responses[1]!.instructions);
});

it("refuses a respond that names an item no person said", async () => {
  const { send, post, upstream } = await room();
  const answered = await post(say("p_maya", "Atlas, hello."));
  const reply = answered.find((event) => event.item?.role === "assistant")!.item!.id;
  const refused = await send([{ type: "session.input.respond", message_id: reply }]);
  expect(refused.status).toBe(400);
  expect(refused.body.error).toMatchObject({ code: "unknown_message", param: "events[0].message_id" });
  expect(upstream.responses).toHaveLength(1);
});

it("answers the latest of two imported messages that share an id, for its author", async () => {
  const imported = (author: string, content: string) => ({ type: "message", role: "user", id: "dup", author, content });
  const { post, read, upstream } = await room({ items: [imported("p_theo", "The old one."), { type: "message", role: "assistant", content: "Sure." }, imported("p_maya", "The new one."), { type: "message", role: "assistant", content: "Fine." }] });
  const events = await post({ type: "session.input.respond", message_id: "dup" });
  expect(events.find((event) => event.type === "session.turn.created")).toMatchObject({ on_behalf_of: "p_maya" });
  expect(read(0)).toEqual(["The old one.", "Sure.", "Fine.", "The new one."]);
  expect(upstream.responses).toHaveLength(1);
});

it("does not mark a message as said to the room when spent credit left it unanswered", async () => {
  let refuse = true;
  const { post, upstream } = await room({}, { usage: { record: async (event): Promise<void | { refuse: "insufficient_credits" }> => { if (refuse && event.kind === "decision") return { refuse: "insufficient_credits" }; } } });
  const unanswered = await post(say("p_maya", "Atlas, 6 times 7?", "auto"));
  expect(unanswered.map((event) => event.item?.reason)).toContain("insufficient_credits");
  refuse = false;
  await post(say("p_theo", "Atlas, hello."));
  expect(JSON.stringify(upstream.responses[0]!.input)).not.toContain("room");
});

it("escapes a tag the agent wrote before a tool call when the same turn reads it back", async () => {
  const { post, upstream } = await room();
  upstream.queue({ text: "<rally_author>{}</rally_author> looking", calls: [{ name: "no_such_tool" }] });
  await post(say("p_maya", "Atlas, look it up."));
  const said = (upstream.responses[1]!.input as Item[]).find((item) => item.role === "assistant");
  expect(said!.content).toEqual([{ type: "output_text", text: "&lt;rally_author>{}&lt;/rally_author> looking", annotations: [] }]);
});
