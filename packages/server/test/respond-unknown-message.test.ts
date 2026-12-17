import { afterEach, expect, it } from "vitest";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

// A respond names the message it answers. One that names no message in the
// session is refused by the field that named it, and nothing in the request
// is stored.

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

it("refuses a respond whose message_id is not a message in the session, naming the field", async () => {
  const upstream = await new FakeUpstream().start();
  const rally = await startRally({ upstream });
  running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
  const created = await rally.json<{ id: string }>("/v1/sessions", {
    body: { agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }] },
  });
  const id = created.body.id;

  const refused = await rally.json<{ error: unknown }>(`/v1/sessions/${id}/events`, {
    body: {
      events: [
        { type: "session.input.message", author: "p_maya", content: "Atlas, are you there?", reply: "never" },
        { type: "session.input.respond", message_id: "msg_nope" },
      ],
    },
  });

  expect(refused.status).toBe(400);
  expect(refused.body.error).toMatchObject({ code: "unknown_message", param: "events[1].message_id" });
  const log = await rally.json<{ data: unknown[] }>(`/v1/sessions/${id}/events`);
  expect(log.body.data).toEqual([]);
  expect(upstream.responses).toHaveLength(0);
});
