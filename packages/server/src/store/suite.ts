import { mintId } from "../ids";
import type { AppendEntry, Lease, SessionStore } from "./types";

/**
 * The guarantees every session store must keep (design, "The store"), as
 * checks a self-hoster runs against a store of their own. Each check makes
 * its own account and session, so they may share one database. Framework
 * free: run each `check` from any test runner; a check throws on failure.
 *
 *   for (const guarantee of storeGuarantees(() => myStore)) it(guarantee.name, guarantee.check);
 */
export interface StoreGuarantee {
  name: string;
  check(): Promise<void>;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Store guarantee failed: ${message}`);
}

const AGENT = { model: "test/model" };

async function newSession(store: SessionStore): Promise<{ accountId: string; sessionId: string }> {
  const accountId = mintId("acct");
  const sessionId = mintId("sess");
  await store.create({
    id: sessionId,
    accountId,
    agent: AGENT,
    budgetLimit: null,
    metadata: {},
    participants: [{ id: "p_maya", name: "Maya", instructions: null, tools: [], metadata: {} }],
    credentials: [],
    items: [],
  });
  return { accountId, sessionId };
}

/** One message for the agent and the turn it starts, as an events request writes them. */
function messageEntry(content: string, clientId?: string): AppendEntry {
  const messageId = mintId("msg");
  return {
    ...(clientId ? { clientId } : {}),
    events: [{ type: "session.item.done", turn_id: null, item: { type: "message", role: "user", id: messageId, author: "p_maya", content } }],
    turn: { id: mintId("turn"), onBehalfOf: "p_maya", messageId, agent: AGENT },
  };
}

const done = { status: "completed" as const, usage: { cost: 0, input_tokens: 0, output_tokens: 0 }, events: [] };

export function storeGuarantees(makeStore: () => SessionStore): StoreGuarantee[] {
  return [
    {
      name: "1. sequences are unique and increasing within a session",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        await Promise.all(
          Array.from({ length: 12 }, (_, index) =>
            store.append(accountId, sessionId, { entries: [{ events: [{ type: "session.item.done", item: { type: "message", role: "user", content: String(index) } }] }] }),
          ),
        );
        const events = await store.listEvents(accountId, sessionId, 0, null);
        assert(events, "the session was not found");
        const sequences = events.map((event) => event.sequence);
        assert(sequences.length === 12, `expected 12 events, found ${sequences.length}`);
        assert(sequences.every((sequence, index) => sequence === index + 1), `sequences were ${sequences.join(",")}`);
      },
    },
    {
      name: "2. an append with a lease token that is no longer current writes nothing",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const first = await store.append(accountId, sessionId, { entries: [messageEntry("one")], schedule: true });
        assert(first.granted, "the first turn was not granted");
        const stale: Lease = { turnId: first.granted.turnId, token: "not-the-token" };
        const written = await store.append(accountId, sessionId, { entries: [{ events: [{ type: "session.item.done", item: { type: "message", role: "assistant", content: "late" } }] }], lease: stale });
        assert(!written.written, "a stale lease wrote");
        const renewed = await store.renewTurn(accountId, sessionId, stale, 0);
        assert(!renewed.held, "a stale lease renewed");
        const released = await store.releaseTurn(accountId, sessionId, stale, done);
        assert(!released.released, "a stale lease released");
        const events = await store.listEvents(accountId, sessionId, 0, null);
        assert(!events?.some((event) => (event.item as { content?: unknown } | undefined)?.content === "late"), "the stale append is in the log");
      },
    },
    {
      name: "3. a client event id appended twice is stored once",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const [left, right] = await Promise.all([
          store.append(accountId, sessionId, { entries: [messageEntry("hello", "client-1")] }),
          store.append(accountId, sessionId, { entries: [messageEntry("hello", "client-1")] }),
        ]);
        assert(left.duplicates.length + right.duplicates.length === 1, "neither or both appends saw the duplicate");
        const events = await store.listEvents(accountId, sessionId, 0, null);
        assert(events?.filter((event) => event.type === "session.item.done").length === 1, "the message was stored twice");
      },
    },
    {
      name: "4. a turn is never lost between a release and a queueing, and queued turns run in message order",
      async check() {
        const store = makeStore();
        for (let round = 0; round < 8; round += 1) {
          const { accountId, sessionId } = await newSession(store);
          const first = await store.append(accountId, sessionId, { entries: [messageEntry("first")], schedule: true });
          assert(first.granted, "the first turn was not granted");
          const [release, queued] = await Promise.all([
            store.releaseTurn(accountId, sessionId, first.granted, done),
            store.append(accountId, sessionId, { entries: [messageEntry("second")], schedule: true }),
          ]);
          const carried = release.next ?? queued.granted;
          assert(carried, "the second turn was neither handed over nor granted");
          assert(!(release.next && queued.granted), "the second turn was granted twice");
        }
        const { accountId, sessionId } = await newSession(store);
        const holder = await store.append(accountId, sessionId, { entries: [messageEntry("holder")], schedule: true });
        const later = [messageEntry("a"), messageEntry("b"), messageEntry("c")];
        for (const entry of later) await store.append(accountId, sessionId, { entries: [entry], schedule: true });
        let lease = holder.granted;
        const order: string[] = [];
        while (lease) {
          const release = await store.releaseTurn(accountId, sessionId, lease, done);
          lease = release.next;
          if (lease) order.push(lease.turnId);
        }
        const expected = later.map((entry) => entry.turn!.id);
        assert(order.join() === expected.join(), `queued turns ran as ${order.join()}, not ${expected.join()}`);
      },
    },
    {
      name: "5. at most one turn holds a session",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, index) => store.append(accountId, sessionId, { entries: [messageEntry(String(index))], schedule: true })),
        );
        const granted = results.filter((result) => result.granted);
        assert(granted.length === 1, `${granted.length} requests were granted the session`);
        const loaded = await store.load(accountId, sessionId);
        assert(loaded?.queued.length === 9, `expected 9 queued turns, found ${loaded?.queued.length}`);
      },
    },
    {
      name: "6. no read or write succeeds without the session's account id",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const other = mintId("acct");
        assert((await store.load(other, sessionId)) === null, "load answered another account");
        assert((await store.listEvents(other, sessionId, 0, null)) === null, "listEvents answered another account");
        const appended = await store.append(other, sessionId, { entries: [messageEntry("intruder")], schedule: true });
        assert(!appended.written, "append wrote for another account");
        assert((await store.update(other, sessionId, { metadata: { taken: true } })) === null, "update wrote for another account");
        assert((await store.putParticipant(other, sessionId, { id: "p_x", name: "X", instructions: null, tools: [], metadata: {} }, [])) === null, "putParticipant wrote for another account");
        assert((await store.removeParticipant(other, sessionId, "p_maya")) === null, "removeParticipant wrote for another account");
        assert((await store.getCredential(other, sessionId, null, "any")) === null, "getCredential answered another account");
        assert(!(await store.delete(other, sessionId)), "delete removed another account's session");
        const own = await store.load(accountId, sessionId);
        assert(own && own.session.lastSequence === 0 && own.participants.length === 1, "another account changed the session");
      },
    },
    {
      name: "7. a turn waiting on the developer holds the session with no lease and is never interrupted",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const first = await store.append(accountId, sessionId, { entries: [messageEntry("call a tool")], schedule: true });
        assert(first.granted, "the turn was not granted");
        await store.releaseTurn(accountId, sessionId, first.granted, {
          ...done,
          status: "requires_action",
          waiting: { pendingCalls: [{ callId: "call_1", turnId: first.granted.turnId, name: "run_sql", arguments: "{}", onBehalfOf: "p_maya", parentId: null }] },
        });
        const loaded = await store.load(accountId, sessionId);
        assert(loaded?.holder?.id === first.granted.turnId && loaded.holder.status === "requires_action", "the waiting turn does not hold the session");
        assert(loaded.session.leaseExpiresAt === null, "a waiting turn has a lease");
        const next = await store.append(accountId, sessionId, { entries: [messageEntry("meanwhile")], repair: { interruptTurnId: first.granted.turnId }, schedule: true });
        assert(next.granted === null, "another turn started while one waits");
        assert(!next.events.some((event) => event.type === "session.turn.interrupted"), "the waiting turn was interrupted");
        const answered = await store.append(accountId, sessionId, { entries: [{ answer: { callId: "call_1", output: "ok", isError: false }, events: [] }], schedule: true });
        assert(answered.granted?.turnId === first.granted.turnId, "answering the last call did not resume the waiting turn");
      },
    },
    {
      name: "8. a message for the agent and its turn are stored in one transaction",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const entry = messageEntry("together");
        await store.append(accountId, sessionId, { entries: [entry] });
        const clash = messageEntry("must not be stored alone");
        clash.turn!.id = entry.turn!.id;
        let failed = false;
        try {
          await store.append(accountId, sessionId, { entries: [clash] });
        } catch {
          failed = true;
        }
        const events = await store.listEvents(accountId, sessionId, 0, null);
        const contents = events?.map((event) => (event.item as { content?: unknown } | undefined)?.content);
        assert(failed || !contents?.includes("must not be stored alone"), "a message was stored when its turn could not be");
        assert(!contents?.includes("must not be stored alone"), "a message was stored without its turn");
        const loaded = await store.load(accountId, sessionId);
        assert(loaded?.queued.some((turn) => turn.id === entry.turn!.id), "the message's turn was not stored with it");
      },
    },
  ];
}
