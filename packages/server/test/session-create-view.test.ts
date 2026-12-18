import { afterEach, describe, expect, it } from "vitest";
import { watchPostgres } from "./helpers/postgres-wire";
import { startRally } from "./helpers/rally";
import { FakeUpstream } from "./helpers/upstream";

const running: { stop(): Promise<void> | void }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

describe("creating a session", () => {
  it("answers with the session a read returns, written in one statement and never read back", async () => {
    const upstream = await new FakeUpstream().start();
    const rally = await startRally({ upstream });
    running.push({ stop: () => rally.close() }, { stop: () => upstream.stop() });
    const wire = watchPostgres();
    running.unshift({ stop: () => wire.restore() });

    const created = await rally.json<Record<string, unknown> & { id: string }>("/v1/sessions", {
      body: {
        agent: { model: "deepseek/deepseek-v4.1-flash-1214", instructions: "You help a team.", addressing: { agent_name: "Atlas" } },
        // Out of order: a read lists those who joined together by id, in code point order.
        participants: [
          { id: "p_\u{1F600}", name: "Grin" },
          { id: "p_amy", name: "Amy", instructions: "Short answers.", metadata: { seat: 2 } },
          { id: "p_\uFF21", name: "Wide" },
          { id: "p_Amy", name: "Other Amy" },
        ],
        budget: { limit: 5 },
        metadata: { team: "data" },
        items: [
          { type: "message", role: "user", author: "p_amy", content: "Earlier." },
          { type: "message", role: "assistant", content: "Noted." },
        ],
      },
    });
    expect(created.status).toBe(200);
    expect(wire.statements).toEqual(["WITH"]);

    const read = await rally.json<Record<string, unknown>>(`/v1/sessions/${created.body.id}`);
    expect(wire.statements).toEqual(["WITH", "SELECT"]);
    expect(created.body).toEqual(read.body);
    expect(read.body).toMatchObject({ status: "idle", last_sequence: 2, budget: { limit: 5, used: 0 }, metadata: { team: "data" } });
    expect((read.body.participants as { id: string }[]).map((participant) => participant.id)).toEqual(["p_Amy", "p_amy", "p_\uFF21", "p_\u{1F600}"]);
  });
});
