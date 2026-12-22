import { afterEach, beforeEach, expect, it } from "vitest";
import type { RunningRally } from "./helpers/rally";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

let upstream: FakeUpstream;
let rally: RunningRally;
beforeEach(async () => {
  upstream = await new FakeUpstream().start();
  rally = await startRally({ upstream });
});
afterEach(async () => {
  await rally.close();
  await upstream.stop();
});

const participants = [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }];

it("compacts a room transcript and keeps Theo's unanswered message as the actor (acceptance 16)", async () => {
  const input = [
    { role: "user", author: "p_maya", content: "Atlas, write the Q3 revenue report." },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Q3 revenue was 4.2M, up 8%." }] },
    { role: "user", author: "p_theo", content: "Maya, nice numbers." },
    { role: "user", author: "p_maya", content: "Thanks Theo." },
    { type: "rally:no_reply", id: "nr_1" },
    { role: "user", author: "p_theo", content: "Atlas, can you shorten it?" },
  ];
  upstream.queue({ text: "Maya asked for the Q3 revenue report: 4.2M, up 8%. Theo and Maya chatted." });
  const compacted = await rally.json<{ output: Record<string, unknown>[] }>("/v1/responses/compact", {
    body: { model: "openai/gpt-6.1-terra", participants, input },
  });
  expect(compacted.status).toBe(200);
  expect(compacted.body.output.map((item) => item.type)).toEqual(["compaction", "message"]);
  expect(compacted.body.output[1]).toMatchObject({ author: "p_theo", content: "Atlas, can you shorten it?" });
  expect(JSON.stringify(upstream.responses[0]!.input)).toContain("Q3 revenue report");

  upstream.queue({ text: "Shorter: 4.2M, up 8%." });
  await rally.json("/v1/responses", {
    body: { model: "openai/gpt-6.1-terra", participants, addressing: { mode: "always" }, input: [...compacted.body.output, { role: "user", author: "p_theo", content: "Atlas, what did Maya ask for?" }] },
  });
  const sent = upstream.responses[1]!;
  expect(String(sent.instructions)).toContain("<rally_summary>");
  expect(String(sent.instructions)).toContain("Maya asked for the Q3 revenue report");
  expect(JSON.stringify(sent.input)).toContain("p_theo");

  const foreign = await rally.json<{ error: { code: string } }>("/v1/responses", {
    body: { model: "m", input: [{ type: "compaction", encrypted_content: "gAAAA-openai" }, { role: "user", content: "hi" }] },
  });
  expect(foreign.body.error.code).toBe("unreadable_compaction");
});

it("tells the summary writer which message was for the people by the id its rally:no_reply names", async () => {
  upstream.queue({ text: "Summary." });
  await rally.json("/v1/responses/compact", {
    body: {
      model: "openai/gpt-6.1-terra",
      participants,
      input: [
        { role: "user", id: "m1", author: "p_maya", content: "Atlas, a line about the sea." },
        { role: "user", id: "m2", author: "p_theo", content: "Maya, lunch at noon?" },
        { type: "rally:no_reply", id: "nr_1", message_id: "m2", reason: "people" },
        // Names a message an earlier compaction removed: it says nothing about the ones here.
        { role: "user", id: "m3", author: "p_maya", content: "Atlas, are you there?" },
        { type: "rally:no_reply", id: "nr_2", message_id: "m0", reason: "people" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "The sea is wide." }] },
        { role: "user", id: "m4", author: "p_theo", content: "Atlas, thanks." },
      ],
    },
  });
  const sent = JSON.stringify(upstream.responses[0]!.input);
  expect(sent).toContain("Maya (p_maya): Atlas, a line about the sea.");
  expect(sent).toContain("Theo (p_theo) [to the people, not the agent]: Maya, lunch at noon?");
  expect(sent).toContain("Maya (p_maya): Atlas, are you there?");
});
