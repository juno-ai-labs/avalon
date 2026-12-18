import { afterEach, expect, it } from "vitest";
import { startRally } from "./helpers/rally";
import { latch } from "./helpers/staging";
import { FakeUpstream } from "./helpers/upstream";

const running: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const thing of running.splice(0)) await thing.stop();
});

it("drains on Node: takes no new request and resolves only once work handed to waitUntil has settled", async () => {
  const upstream = await new FakeUpstream().start();
  // The answer's debit runs under waitUntil after the answer is sent; it is held here.
  const debit = latch();
  let debited = false;
  const rally = await startRally({
    upstream,
    config: {
      usage: {
        record: async () => {
          await debit.promise;
          debited = true;
          return undefined;
        },
      },
    },
  });
  running.push({ stop: () => upstream.stop() });
  upstream.queue({ text: "Hello." });
  const answered = await rally.json<{ output: { type: string }[] }>("/v1/responses", {
    body: { model: "deepseek/deepseek-v4.1-flash-1214", input: "Hi." },
  });
  expect(answered.status).toBe(200);

  let debitedWhenDrained: boolean | null = null;
  const drained = rally.drain().then(() => {
    debitedWhenDrained = debited;
  });
  await expect(fetch(`${rally.url}/health`)).rejects.toThrow();
  debit.open();
  await drained;
  expect(debitedWhenDrained).toBe(true);
});
