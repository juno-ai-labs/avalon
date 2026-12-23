import { mintId } from "../ids";
import type { AppendEntry, CompactionEvent, Lease, ReceiptStart, SessionStore } from "./types";

/**
 * The guarantees every session store must keep (design, "The store"), as
 * checks a self-hoster runs against a store of their own. Each check makes
 * its own account and session, so they may share one database. Framework
 * free: run each `check` from any test runner; a check throws on failure.
 *
 * `makeStore` is given a clock, in milliseconds since the epoch, by the checks
 * that need time to pass (a lease expiring); the store must read its time from
 * it. The other checks call it with none.
 *
 *   for (const guarantee of storeGuarantees((clock) => myStore({ clock }))) it(guarantee.name, guarantee.check);
 */
export interface StoreGuarantee {
  name: string;
  check(): Promise<void>;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Store guarantee failed: ${message}`);
}

const AGENT = { model: "test/model" };

async function newSession(store: SessionStore, budgetLimitMicro: number | null = null): Promise<{ accountId: string; sessionId: string }> {
  const accountId = mintId("acct");
  const sessionId = mintId("sess");
  await store.create({
    id: sessionId,
    accountId,
    agent: AGENT,
    budgetLimitMicro,
    metadata: {},
    participants: [{ id: "p_maya", name: "Maya", instructions: null, tools: [], metadata: {} }],
    credentials: [{ participantId: null, serverLabel: "docs", serverUrl: "https://mcp.example.com/mcp", ciphertext: "v1.test.ciphertext", toolList: null }],
    items: [],
  });
  return { accountId, sessionId };
}

/** One message for the agent and the turn it starts, as an events request writes them. */
function messageEntry(content: string, clientId?: string, author = "p_maya"): AppendEntry {
  const messageId = mintId("msg");
  return {
    ...(clientId ? { clientId } : {}),
    events: [{ type: "session.item.done", turn_id: null, item: { type: "message", role: "user", id: messageId, author, content } }],
    turn: { id: mintId("turn"), onBehalfOf: author, messageId, agent: AGENT },
  };
}

/**
 * A message that asks to steer, as an events request writes it: stored as a
 * steer if the author's turn is running, else queued as its own turn.
 */
function steerEntry(content: string, author = "p_maya"): AppendEntry {
  const messageId = mintId("msg");
  const turnId = mintId("turn");
  const item = { type: "message", role: "user", id: messageId, author, content };
  return {
    events: [{ type: "session.item.done", turn_id: null, item }, { type: "session.message.requeued", turn_id: turnId, message_id: messageId }],
    turn: { id: turnId, onBehalfOf: author, messageId, agent: AGENT },
    steer: { author, events: [{ type: "session.item.done", turn_id: null, item: { ...item, delivery: "steer" } }] },
  };
}

/** A respond: a turn and no event, as `session.input.respond` writes it. */
function respondEntry(clientId: string): AppendEntry {
  return { clientId, events: [], turn: { id: mintId("turn"), onBehalfOf: "p_maya", messageId: null, agent: AGENT } };
}

/** A cancel of whichever turn holds the session, as `session.input.cancel` writes it. */
function cancelEntry(clientId: string): AppendEntry {
  return { clientId, events: [], cancel: { turnId: null } };
}

function receipt(lease: Lease, key: string): ReceiptStart {
  return { turnId: lease.turnId, key, kind: "mcp", callId: `call_${key}`, name: "docs__search" };
}

/** A release that read every steer stored before it. */
const done = { status: "completed" as const, readThrough: Number.MAX_SAFE_INTEGER, usage: { cost: 0, input_tokens: 0, output_tokens: 0 }, events: [] };

export function storeGuarantees(makeStore: (clock?: () => number) => SessionStore): StoreGuarantee[] {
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
        assert(!(await store.startReceipt(accountId, sessionId, stale, receipt(stale, "late"))), "a stale lease started a receipt");
        const events = await store.listEvents(accountId, sessionId, 0, null);
        assert(!events?.some((event) => (event.item as { content?: unknown } | undefined)?.content === "late"), "the stale append is in the log");
        const loaded = await store.load(accountId, sessionId);
        assert(loaded?.receipts.length === 0, "the stale receipt is stored");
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
        // `load` reports which of a request's client ids are stored, in its one read, so a retry skips what its first attempt paid for.
        const reported = await store.load(accountId, sessionId, ["client-1", "client-new"]);
        assert(reported?.storedClientIds.join() === "client-1", `load reported stored client ids ${JSON.stringify(reported?.storedClientIds)}, not ["client-1"]`);

        // An entry that stores no event (a respond, a cancel) keeps its id all the same.
        const responding = await newSession(store);
        const responds = await Promise.all([
          store.append(responding.accountId, responding.sessionId, { entries: [respondEntry("respond-1")], schedule: true }),
          store.append(responding.accountId, responding.sessionId, { entries: [respondEntry("respond-1")], schedule: true }),
        ]);
        assert(responds[0].duplicates.length + responds[1].duplicates.length === 1, "neither or both responds saw the duplicate");
        const responded = await store.load(responding.accountId, responding.sessionId);
        assert(responded?.holder && responded.queued.length === 0, "a retried respond started a second turn");

        const lease = responds[0].granted ?? responds[1].granted;
        assert(lease, "the respond's turn was not granted");
        await store.append(responding.accountId, responding.sessionId, { entries: [cancelEntry("cancel-1")] });
        assert((await store.renewTurn(responding.accountId, responding.sessionId, lease, 0)).cancelRequested, "the cancel did not reach the turn that held the session");
        const released = await store.releaseTurn(responding.accountId, responding.sessionId, lease, { ...done, status: "cancelled" });
        assert(released.released, "the cancelled turn did not release");
        const next = await store.append(responding.accountId, responding.sessionId, { entries: [messageEntry("next")], schedule: true });
        assert(next.granted, "the next turn was not granted");
        const retried = await store.append(responding.accountId, responding.sessionId, { entries: [cancelEntry("cancel-1")] });
        assert(retried.duplicates.join() === "cancel-1", "a retried cancel was not reported as a duplicate");
        assert(!(await store.renewTurn(responding.accountId, responding.sessionId, next.granted, 0)).cancelRequested, "a retried cancel cancelled the next turn");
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

        // A release that holds the queue (no credit left) leaves it for the next write that schedules.
        const held = await newSession(store);
        const running = await store.append(held.accountId, held.sessionId, { entries: [messageEntry("running")], schedule: true });
        const waiting = messageEntry("waiting");
        await store.append(held.accountId, held.sessionId, { entries: [waiting], schedule: true });
        assert(running.granted, "the first turn was not granted");
        const stopped = await store.releaseTurn(held.accountId, held.sessionId, running.granted, { ...done, status: "failed", holdQueue: true });
        assert(stopped.released && stopped.next === null, "a release that holds the queue handed the session over");
        const idle = await store.load(held.accountId, held.sessionId);
        assert(idle?.session.status === "idle" && idle.holder === null && idle.queued.length === 1, "a held queue did not leave the session idle with its turn queued");
        const resumed = await store.append(held.accountId, held.sessionId, { entries: [messageEntry("top-up")], schedule: true });
        assert(resumed.granted?.turnId === waiting.turn!.id, "the next message did not start the held queue's oldest turn");

        // A participant leaving frees the session from their waiting turn; the next queued turn starts in the same write.
        const leaving = await newSession(store);
        await store.putParticipant(leaving.accountId, leaving.sessionId, { id: "p_theo", name: "Theo", instructions: null, tools: [], metadata: {} }, []);
        const theos = await store.append(leaving.accountId, leaving.sessionId, { entries: [messageEntry("theo's", undefined, "p_theo")], schedule: true });
        assert(theos.granted, "Theo's turn was not granted");
        await store.releaseTurn(leaving.accountId, leaving.sessionId, theos.granted, {
          ...done,
          status: "requires_action",
          waiting: { pendingCalls: [{ id: "fc_theo", callId: "call_theo", turnId: theos.granted.turnId, name: "run_sql", arguments: "{}", onBehalfOf: "p_theo", parentId: null }] },
        });
        const mayas = messageEntry("maya's");
        await store.append(leaving.accountId, leaving.sessionId, { entries: [mayas], schedule: true });
        const left = await store.removeParticipant(leaving.accountId, leaving.sessionId, "p_theo");
        assert(left?.granted?.turnId === mayas.turn!.id, "removing the waiting turn's participant did not start the next queued turn");

        // A raised budget frees a session at its budget; the queue it held starts in the same write.
        const budget = await newSession(store, 1_000_000);
        const spent = await store.append(budget.accountId, budget.sessionId, { entries: [messageEntry("spends it")], schedule: true });
        const blocked = messageEntry("blocked");
        await store.append(budget.accountId, budget.sessionId, { entries: [blocked], schedule: true });
        assert(spent.granted, "the spending turn was not granted");
        await store.releaseTurn(budget.accountId, budget.sessionId, spent.granted, { ...done, status: "failed", addCost: { costMicro: 1_000_000, participant: "p_maya" } });
        const raised = await store.update(budget.accountId, budget.sessionId, { budgetLimitMicro: null });
        assert(raised?.granted?.turnId === blocked.turn!.id, "raising the budget did not start the queued turn");

        // Usage at the limit holds the queue whatever the caller passed: a release or an append that brings it there hands over nothing.
        const limited = await newSession(store, 1_000_000);
        const costly = await store.append(limited.accountId, limited.sessionId, { entries: [messageEntry("costly")], schedule: true });
        await store.append(limited.accountId, limited.sessionId, { entries: [messageEntry("after it")], schedule: true });
        assert(costly.granted, "the costly turn was not granted");
        const ended = await store.releaseTurn(limited.accountId, limited.sessionId, costly.granted, { ...done, addCost: { costMicro: 1_000_000, participant: "p_maya" } });
        assert(ended.released && ended.next === null, "a release that brought usage to the limit handed the session over");
        const atLimit = await store.load(limited.accountId, limited.sessionId);
        assert(atLimit?.session.status === "budget_reached" && atLimit.queued.length === 1, `a release at the limit left the session ${atLimit?.session.status} with ${atLimit?.queued.length} queued`);
        const charged = await newSession(store, 1_000_000);
        const decided = await store.append(charged.accountId, charged.sessionId, { entries: [messageEntry("one decision too many")], addCost: { costMicro: 1_000_000, participant: null }, schedule: true });
        assert(decided.granted === null, "an append whose cost reached the limit started a turn");

        // Usage and the limit are whole micro-dollars, summed exactly, and the
        // release decides the budget from the limit as stored, not the turn's view:
        // a limit raised while the turn ran leaves the session free.
        const exact = await newSession(store, 300_000);
        const summing = await store.append(exact.accountId, exact.sessionId, { entries: [messageEntry("sums it")], schedule: true });
        assert(summing.granted, "the summing turn was not granted");
        const first = await store.append(exact.accountId, exact.sessionId, { entries: [], lease: summing.granted, addCost: { costMicro: 100_000, participant: "p_maya" } });
        assert(first.usageTotalMicro === 100_000 && first.budgetLimitMicro === 300_000, `an append reported usage ${first.usageTotalMicro} against limit ${first.budgetLimitMicro}`);
        const afterFirst = await store.load(exact.accountId, exact.sessionId);
        assert(afterFirst?.session.usageCostMicro === first.usageTotalMicro, `an append reported usage ${first.usageTotalMicro} where ${afterFirst?.session.usageCostMicro} is stored`);
        await store.update(exact.accountId, exact.sessionId, { budgetLimitMicro: 500_000 });
        // The turn's next append or renewal reports the raised limit.
        const seen = await store.append(exact.accountId, exact.sessionId, { entries: [], lease: summing.granted });
        assert(seen.budgetLimitMicro === 500_000 && seen.usageTotalMicro === 100_000, `an append after the raise reported usage ${seen.usageTotalMicro} against limit ${seen.budgetLimitMicro}`);
        const renewed = await store.renewTurn(exact.accountId, exact.sessionId, summing.granted, 0);
        assert(renewed.held && renewed.budgetLimitMicro === 500_000, `a renewal after the raise reported limit ${renewed.budgetLimitMicro}`);
        await store.append(exact.accountId, exact.sessionId, { entries: [messageEntry("queued behind")], schedule: true });
        const summed = await store.releaseTurn(exact.accountId, exact.sessionId, summing.granted, { ...done, addCost: { costMicro: 200_000, participant: "p_maya" } });
        assert(summed.next !== null, "a release under a budget raised mid-turn handed nothing over");
        const read = await store.load(exact.accountId, exact.sessionId);
        assert(
          read?.session.usageCostMicro === 300_000 && read.session.usageByParticipantMicro.p_maya === 300_000 && read.session.status === "in_progress",
          `usage ${read?.session.usageCostMicro} (Maya ${read?.session.usageByParticipantMicro.p_maya}) left the session ${read?.session.status}`,
        );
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
        // The owner's own state, so each method below has something real to read or change.
        const mine = await store.append(accountId, sessionId, { entries: [messageEntry("mine")], schedule: true });
        const lease = mine.granted;
        assert(lease, "the owner's turn was not granted");
        assert(await store.startReceipt(accountId, sessionId, lease, receipt(lease, "own")), "the owner's receipt was not started");
        assert(await store.getCredential(accountId, sessionId, null, "docs"), "the owner's credential was not found");
        const before = await store.load(accountId, sessionId);
        assert(before, "the owner's session was not found");

        const other = mintId("acct");
        assert((await store.load(other, sessionId)) === null, "load answered another account");
        assert((await store.loadHead(other, sessionId)) === null, "loadHead answered another account");
        assert((await store.listEvents(other, sessionId, 0, null)) === null, "listEvents answered another account");
        const appended = await store.append(other, sessionId, { entries: [messageEntry("intruder")], schedule: true });
        assert(!appended.written, "append wrote for another account");
        assert((await store.update(other, sessionId, { metadata: { taken: true } })) === null, "update wrote for another account");
        assert((await store.putParticipant(other, sessionId, { id: "p_x", name: "X", instructions: null, tools: [], metadata: {} }, [])) === null, "putParticipant wrote for another account");
        assert((await store.removeParticipant(other, sessionId, "p_maya")) === null, "removeParticipant wrote for another account");
        assert((await store.getCredential(other, sessionId, null, "docs")) === null, "getCredential answered another account");
        assert(!(await store.renewTurn(other, sessionId, lease, 0)).held, "renewTurn renewed for another account");
        assert(!(await store.releaseTurn(other, sessionId, lease, done)).released, "releaseTurn released for another account");
        await store.putToolList(other, sessionId, null, "docs", [{ name: "planted" }]);
        assert(!(await store.startReceipt(other, sessionId, lease, receipt(lease, "planted"))), "startReceipt wrote for another account");
        await store.settleReceipt(other, sessionId, { turnId: lease.turnId, key: "own" }, { status: "succeeded", result: "planted" });
        assert(!(await store.delete(other, sessionId)), "delete removed another account's session");

        const own = await store.load(accountId, sessionId);
        assert(own && own.session.lastSequence === before.session.lastSequence && own.participants.length === 1, "another account changed the session");
        assert(own.session.leaseExpiresAt === before.session.leaseExpiresAt, "another account renewed the owner's lease");
        assert(own.holder?.id === lease.turnId && own.holder.status === "in_progress", "another account ended the owner's turn");
        assert(own.credentials.find((credential) => credential.serverLabel === "docs")?.toolList === null, "another account wrote a tool list");
        assert(own.receipts.map((stored) => `${stored.key}:${stored.status}`).join() === "own:started", `another account wrote receipts: ${own.receipts.map((stored) => `${stored.key}:${stored.status}`).join()}`);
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
          waiting: { pendingCalls: [{ id: "fc_1", callId: "call_1", turnId: first.granted.turnId, name: "run_sql", arguments: "{}", onBehalfOf: "p_maya", parentId: null }] },
        });
        const loaded = await store.load(accountId, sessionId);
        assert(loaded?.holder?.id === first.granted.turnId && loaded.holder.status === "requires_action", "the waiting turn does not hold the session");
        assert(loaded.session.leaseExpiresAt === null, "a waiting turn has a lease");
        const next = await store.append(accountId, sessionId, { entries: [messageEntry("meanwhile")], repair: { interruptTurnId: first.granted.turnId }, schedule: true });
        assert(next.granted === null, "another turn started while one waits");
        assert(!next.events.some((event) => event.type === "session.turn.interrupted"), "the waiting turn was interrupted");
        const answered = await store.append(accountId, sessionId, { entries: [{ answer: { callId: "call_1", output: "ok", isError: false }, events: [] }], schedule: true });
        assert(answered.granted?.turnId === first.granted.turnId, "answering the last call did not resume the waiting turn");

        // A call is keyed by Rally's id, not the upstream's call id: one turn
        // that waits twice on calls with the same call id keeps both.
        const reused = await newSession(store);
        const asking = await store.append(reused.accountId, reused.sessionId, { entries: [messageEntry("call it twice")], schedule: true });
        assert(asking.granted, "the turn was not granted");
        const turnId = asking.granted.turnId;
        const waitOn = (id: string) => ({ ...done, status: "requires_action" as const, waiting: { pendingCalls: [{ id, callId: "call_0", turnId, name: "run_sql", arguments: "{}", onBehalfOf: "p_maya", parentId: null }] } });
        const answer = (output: string) => store.append(reused.accountId, reused.sessionId, { entries: [{ answer: { callId: "call_0", output, isError: false }, events: [] }], schedule: true });
        await store.releaseTurn(reused.accountId, reused.sessionId, asking.granted, waitOn("fc_first"));
        const resumed = await answer("first");
        assert(resumed.granted?.turnId === turnId, "answering the first call did not resume the turn");
        await store.releaseTurn(reused.accountId, reused.sessionId, resumed.granted, waitOn("fc_second"));
        const again = await answer("second");
        assert(again.granted?.turnId === turnId, "answering the second call with the same call id did not resume the turn");
        const calls = (await store.load(reused.accountId, reused.sessionId))?.pendingCalls.filter((call) => call.turnId === turnId).map((call) => `${call.id}:${call.status}:${String(call.output)}`);
        assert(calls?.join() === "fc_first:answered:first,fc_second:answered:second", `the turn's calls are ${calls?.join()}`);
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
    {
      name: "9. an interrupted turn's started receipts are reported unknown, and its lease starts no more",
      async check() {
        let now = 1_800_000_000_000;
        const store = makeStore(() => now);
        const { accountId, sessionId } = await newSession(store);
        const first = await store.load(accountId, sessionId);
        assert(first?.now === now, "the store did not read its time from the clock it was given");
        const running = await store.append(accountId, sessionId, { entries: [messageEntry("call the docs")], schedule: true });
        assert(running.granted, "the turn was not granted");
        assert(await store.startReceipt(accountId, sessionId, running.granted, receipt(running.granted, "search")), "the receipt was not started");
        // A day: past any lease. The turn's process is gone; the next write repairs it.
        now += 86_400_000;
        const repaired = await store.append(accountId, sessionId, { entries: [], repair: { interruptTurnId: running.granted.turnId }, schedule: true });
        const interrupted = repaired.events.find((event) => event.type === "session.turn.interrupted");
        assert(interrupted, "the expired turn was not interrupted");
        assert(JSON.stringify(interrupted.call_ids) === JSON.stringify(["call_search"]), `the interrupted turn reported calls ${JSON.stringify(interrupted.call_ids)}, not its started one`);
        assert(!(await store.startReceipt(accountId, sessionId, running.granted, receipt(running.granted, "after"))), "an interrupted turn's lease started a receipt");
      },
    },
    {
      name: "10. a steer joins only its author's running turn, not a cancelled one, and one stored after the turn's last read is queued at release",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        await store.putParticipant(accountId, sessionId, { id: "p_theo", name: "Theo", instructions: null, tools: [], metadata: {} }, []);
        const running = await store.append(accountId, sessionId, { entries: [messageEntry("go")], schedule: true });
        assert(running.granted, "the turn was not granted");
        const read = (await store.load(accountId, sessionId))!.session.lastSequence;

        // Maya's steer joins her running turn; Theo's is queued as his own.
        const joined = await store.append(accountId, sessionId, { entries: [steerEntry("make it two")], schedule: true });
        assert(joined.events.map((event) => event.type).join() === "session.item.done", `a steer for the running turn stored ${joined.events.map((event) => event.type).join()}`);
        const theos = steerEntry("and mine", "p_theo");
        const queued = await store.append(accountId, sessionId, { entries: [theos], schedule: true });
        assert(queued.events.some((event) => event.type === "session.message.requeued"), "another participant's steer was not queued");
        assert((await store.load(accountId, sessionId))?.queued.map((turn) => turn.id).join() === theos.turn!.id, "the queue is not Theo's turn alone");

        // The turn ends having read nothing after `read`: Maya's steer gets a turn, ordered before Theo's.
        const released = await store.releaseTurn(accountId, sessionId, running.granted, { ...done, readThrough: read });
        const requeued = released.events.find((event) => event.type === "session.message.requeued");
        assert(requeued && released.next?.turnId === requeued.turn_id, "a steer stored after the turn's last read was not handed a turn");
        const steered = await store.load(accountId, sessionId);
        assert(steered?.holder?.onBehalfOf === "p_maya" && steered.queued.map((turn) => turn.id).join() === theos.turn!.id, "the steer's turn is not Maya's, ahead of Theo's");

        // A steer whose author's turn ended before it was written is queued, and the free session starts it.
        await store.releaseTurn(accountId, sessionId, released.next!, done);
        const theosRun = await store.load(accountId, sessionId);
        assert(theosRun?.holder?.id === theos.turn!.id, "Theo's turn did not start");
        const lateSession = await newSession(store);
        const ended = await store.append(lateSession.accountId, lateSession.sessionId, { entries: [messageEntry("go")], schedule: true });
        await store.releaseTurn(lateSession.accountId, lateSession.sessionId, ended.granted!, done);
        const late = steerEntry("make it two");
        const answered = await store.append(lateSession.accountId, lateSession.sessionId, { entries: [late], schedule: true });
        assert(answered.granted?.turnId === late.turn!.id, "a steer appended after its turn released was given no turn");

        // A cancelled turn joins no steer, whether the cancel came in an earlier write or earlier in the same one:
        // its release queues none, so a steer that joined it would get no answer.
        for (const together of [false, true]) {
          const cancelled = await newSession(store);
          const going = await store.append(cancelled.accountId, cancelled.sessionId, { entries: [messageEntry("go")], schedule: true });
          assert(going.granted, "the turn was not granted");
          const after = steerEntry("make it two");
          const entries = together ? [cancelEntry("cancel-1"), after] : [after];
          if (!together) await store.append(cancelled.accountId, cancelled.sessionId, { entries: [cancelEntry("cancel-1")] });
          const sent = await store.append(cancelled.accountId, cancelled.sessionId, { entries, schedule: true });
          assert(sent.events.some((event) => event.type === "session.message.requeued"), `a steer after a cancel${together ? " in the same write" : ""} joined the cancelled turn`);
          const queuedAfter = await store.load(cancelled.accountId, cancelled.sessionId);
          assert(queuedAfter?.queued.map((turn) => turn.id).join() === after.turn!.id, "the steer after a cancel was not queued as its own turn");
        }
      },
    },
    {
      name: "11. a repair is checked again under the lock: a renewed lease is not interrupted, an answered call gets no second output",
      async check() {
        let now = 1_800_000_000_000;
        const store = makeStore(() => now);
        const { accountId, sessionId } = await newSession(store);
        const running = await store.append(accountId, sessionId, { entries: [messageEntry("go")], schedule: true });
        assert(running.granted, "the turn was not granted");
        now += 86_400_000;
        // The caller's load found the lease expired; the turn renewed before the caller wrote.
        const expired = await store.load(accountId, sessionId);
        assert(expired && (expired.session.leaseExpiresAt ?? 0) <= now, "the lease did not expire");
        assert((await store.renewTurn(accountId, sessionId, running.granted, 0)).held, "the turn could not renew");
        const repaired = await store.append(accountId, sessionId, { entries: [], repair: { interruptTurnId: running.granted.turnId }, schedule: true });
        assert(!repaired.events.some((event) => event.type === "session.turn.interrupted"), "a turn that renewed after the caller's load was interrupted");

        const waiting = await newSession(store);
        const asked = await store.append(waiting.accountId, waiting.sessionId, { entries: [messageEntry("call a tool")], schedule: true });
        await store.releaseTurn(waiting.accountId, waiting.sessionId, asked.granted!, {
          ...done,
          status: "requires_action",
          waiting: { pendingCalls: [{ id: "fc_1", callId: "call_1", turnId: asked.granted!.turnId, name: "run_sql", arguments: "{}", onBehalfOf: "p_maya", parentId: null }] },
        });
        now += 61_000;
        // The caller's load found the call overtime; the developer answered it before the caller wrote.
        await store.append(waiting.accountId, waiting.sessionId, { entries: [{ answer: { callId: "call_1", output: "ok", isError: false }, events: [] }], schedule: true });
        const late = await store.append(waiting.accountId, waiting.sessionId, { entries: [], repair: { overtimeCalls: [{ callId: "call_1", output: "not received" }] }, schedule: true });
        assert(!late.events.some((event) => (event.item as { type?: unknown } | undefined)?.type === "function_call_output"), "an answered call was given a second output");
      },
    },
    {
      name: "12. a turn cancelled while it waits, or at its release to wait, answers every call it handed out",
      async check() {
        const store = makeStore();
        const waitingOn = (lease: Lease, callId: string) => ({
          ...done,
          status: "requires_action" as const,
          waiting: { pendingCalls: [{ id: `fc_${callId}`, callId, turnId: lease.turnId, name: "run_sql", arguments: "{}", onBehalfOf: "p_maya", parentId: null }] },
        });
        const answered = (events: { type: string; item?: unknown }[], callId: string) =>
          events.some((event) => event.type === "session.item.done" && (event.item as { type?: unknown; call_id?: unknown } | undefined)?.type === "function_call_output" && (event.item as { call_id?: unknown }).call_id === callId);
        const settled = async (accountId: string, sessionId: string, how: string) => {
          const loaded = await store.load(accountId, sessionId);
          assert(loaded && loaded.holder === null, `the turn ${how} still holds the session`);
          assert(!loaded.pendingCalls.some((call) => call.status === "waiting"), `a call of the turn ${how} is still waiting`);
        };

        // Cancelled while it waits.
        const cancelled = await newSession(store);
        const first = await store.append(cancelled.accountId, cancelled.sessionId, { entries: [messageEntry("call a tool")], schedule: true });
        await store.releaseTurn(cancelled.accountId, cancelled.sessionId, first.granted!, waitingOn(first.granted!, "call_1"));
        const cancel = await store.append(cancelled.accountId, cancelled.sessionId, { entries: [cancelEntry("cancel-1")], schedule: true });
        assert(answered(cancel.events, "call_1"), "a cancelled waiting turn's call got no output");
        assert(cancel.events.some((event) => event.type === "session.turn.cancelled"), "the waiting turn was not cancelled");
        await settled(cancelled.accountId, cancelled.sessionId, "cancelled while waiting");

        // Its author leaves while it waits.
        const left = await newSession(store);
        const second = await store.append(left.accountId, left.sessionId, { entries: [messageEntry("call a tool")], schedule: true });
        await store.releaseTurn(left.accountId, left.sessionId, second.granted!, waitingOn(second.granted!, "call_2"));
        const removed = await store.removeParticipant(left.accountId, left.sessionId, "p_maya");
        assert(removed && answered(removed.events, "call_2"), "the call of a turn whose author left got no output");
        await settled(left.accountId, left.sessionId, "whose author left");

        // A cancel recorded while it ran, read at the release that would have it wait.
        const atRelease = await newSession(store);
        const third = await store.append(atRelease.accountId, atRelease.sessionId, { entries: [messageEntry("call a tool")], schedule: true });
        await store.append(atRelease.accountId, atRelease.sessionId, { entries: [cancelEntry("cancel-3")], schedule: true });
        const released = await store.releaseTurn(atRelease.accountId, atRelease.sessionId, third.granted!, waitingOn(third.granted!, "call_3"));
        assert(released.released && released.events.some((event) => event.type === "session.turn.cancelled"), "a turn cancelled before its release was not settled cancelled");
        assert(answered(released.events, "call_3"), "a turn cancelled at its release left its call with no output");
        await settled(atRelease.accountId, atRelease.sessionId, "cancelled at its release");
      },
    },
    {
      name: "13. after a compaction, load returns its summary first, then the kept tail and everything after, and nothing older",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const said = (content: string, role = "user"): AppendEntry => ({ events: [{ type: "session.item.done", turn_id: null, item: { type: "message", role, content } }] });
        const asked = await store.append(accountId, sessionId, { entries: [messageEntry("one")], schedule: true });
        const lease = asked.granted!;
        await store.append(accountId, sessionId, { entries: [said("two", "assistant"), said("three")], lease });
        const kept = await store.append(accountId, sessionId, { entries: [said("four")], lease });
        const fromSequence = kept.events[0]!.sequence;
        const first: CompactionEvent = { type: "session.compaction", turn_id: lease.turnId, item: { type: "compaction", id: "cmp_1", encrypted_content: "rally1.first" }, from_sequence: fromSequence };
        await store.append(accountId, sessionId, { entries: [{ events: [first] }], lease });
        await store.append(accountId, sessionId, { entries: [said("five")], lease });
        const contents = (items: { type?: unknown; id?: unknown; content?: unknown }[]) => items.map((item) => item.type === "compaction" ? String(item.id) : String(item.content));
        const once = await store.load(accountId, sessionId);
        assert(once, "the session was not found");
        assert(contents(once.items).join(",") === "cmp_1,four,five", `after one compaction load read ${contents(once.items).join(",")}`);

        // A second compaction replaces the first: only the latest summary is read.
        const later = await store.append(accountId, sessionId, { entries: [said("six")], lease });
        const second: CompactionEvent = { type: "session.compaction", turn_id: lease.turnId, item: { type: "compaction", id: "cmp_2", encrypted_content: "rally1.second" }, from_sequence: later.events[0]!.sequence };
        await store.append(accountId, sessionId, { entries: [{ events: [second] }], lease });
        const twice = await store.load(accountId, sessionId);
        assert(contents(twice!.items).join(",") === "cmp_2,six", `after two compactions load read ${contents(twice!.items).join(",")}`);

        // The server's own record: never listed as an event.
        const listed = await store.listEvents(accountId, sessionId, 0, null);
        assert(!listed?.some((event) => event.type === "session.compaction"), "the event list returned a compaction");
      },
    },
    {
      name: "14. an interrupt repair queues a turn for each steer after the turn's recorded read; a cancelled turn queues none",
      async check() {
        let now = 1_800_000_000_000;
        const store = makeStore(() => now);
        const requeued = (events: { type: string }[]) => events.filter((event) => event.type === "session.message.requeued").length;
        /** A running turn that a steer joined, then stored an event of its own after it. */
        const steered = async () => {
          const session = await newSession(store);
          const running = await store.append(session.accountId, session.sessionId, { entries: [messageEntry("go")], schedule: true });
          assert(running.granted, "the turn was not granted");
          const joined = await store.append(session.accountId, session.sessionId, { entries: [steerEntry("make it two")], schedule: true });
          assert(joined.events.map((event) => event.type).join() === "session.item.done", "the steer did not join the running turn");
          const lease = running.granted;
          await store.append(session.accountId, session.sessionId, { entries: [{ events: [{ type: "session.item.done", turn_id: lease.turnId, item: { type: "message", role: "assistant", content: "one" } }] }], lease });
          return { ...session, lease, steerSequence: joined.events[0]!.sequence };
        };
        const interrupt = async (session: { accountId: string; sessionId: string; lease: Lease }) => {
          now += 86_400_000;
          const repaired = await store.append(session.accountId, session.sessionId, { entries: [], repair: { interruptTurnId: session.lease.turnId }, schedule: true });
          assert(repaired.events.some((event) => event.type === "session.turn.interrupted"), "the expired turn was not interrupted");
          return repaired;
        };

        // Stored before the turn's own later event, and never read: queued once, and started.
        const unread = await steered();
        const repaired = await interrupt(unread);
        assert(requeued(repaired.events) === 1, `an interrupt queued ${requeued(repaired.events)} turns for one unread steer`);
        assert(repaired.granted?.turnId === repaired.events.find((event) => event.type === "session.message.requeued")!.turn_id, "the steer's turn did not start");

        // A renewal recorded a read past it: the turn gave it to the model, so nothing is queued.
        const read = await steered();
        assert((await store.renewTurn(read.accountId, read.sessionId, read.lease, read.steerSequence, read.steerSequence)).held, "the turn could not renew");
        assert(requeued((await interrupt(read)).events) === 0, "an interrupt queued a turn for a steer the turn had read");

        // A cancel stops what its author asked for, the steer included: at an interrupt, and at a release.
        const cancelledThenInterrupted = await steered();
        await store.append(cancelledThenInterrupted.accountId, cancelledThenInterrupted.sessionId, { entries: [cancelEntry("cancel-1")] });
        assert(requeued((await interrupt(cancelledThenInterrupted)).events) === 0, "an interrupt queued a turn for a cancelled turn's steer");
        const cancelledThenReleased = await steered();
        await store.append(cancelledThenReleased.accountId, cancelledThenReleased.sessionId, { entries: [cancelEntry("cancel-2")] });
        const released = await store.releaseTurn(cancelledThenReleased.accountId, cancelledThenReleased.sessionId, cancelledThenReleased.lease, { ...done, status: "cancelled", readThrough: 0 });
        assert(released.released && requeued(released.events) === 0 && released.next === null, "a cancelled turn's release queued a turn for its steer");
      },
    },
    {
      name: "15. create returns what only the store knows, and loadHead and update return the row and roster load reads",
      async check() {
        const store = makeStore();
        const accountId = mintId("acct");
        const sessionId = mintId("sess");
        // Joined together, so ordered by id in code point order: "p_Amy" < "p_amy" < "p_\uFF21" < "p_\u{1F600}".
        const ids = ["p_\u{1F600}", "p_amy", "p_\uFF21", "p_Amy"];
        const created = await store.create({
          id: sessionId,
          accountId,
          agent: AGENT,
          budgetLimitMicro: 2_000_000,
          metadata: { team: "data" },
          participants: ids.map((id) => ({ id, name: id, instructions: id === "p_amy" ? "Short answers." : null, tools: [], metadata: { seat: id } })),
          credentials: [
            { participantId: "p_amy", serverLabel: "docs", serverUrl: "https://mcp.example.com/mcp", ciphertext: "v1.test.ciphertext", toolList: null },
            { participantId: null, serverLabel: "docs", serverUrl: "https://mcp.example.com/mcp", ciphertext: "v1.test.shared", toolList: null },
          ],
          items: [{ type: "message", role: "user", content: "earlier" }, { type: "message", role: "assistant", content: "noted" }],
        });
        const loaded = await store.load(accountId, sessionId);
        assert(loaded, "the session was not found");
        assert(created.lastSequence === 2 && loaded.session.lastSequence === 2, `create returned last sequence ${created.lastSequence}, load read ${loaded.session.lastSequence}, not 2`);
        assert(created.createdAt === loaded.session.createdAt, `create returned ${created.createdAt}, load read ${loaded.session.createdAt}`);
        const order = loaded.participants.map((participant) => participant.id).join();
        assert(order === ["p_Amy", "p_amy", "p_\uFF21", "p_\u{1F600}"].join(), `load read the roster in the order ${order}`);

        const head = await store.loadHead(accountId, sessionId);
        assert(JSON.stringify(head) === JSON.stringify({ session: loaded.session, participants: loaded.participants }), "loadHead differs from what load read");

        // New shared entries replace the old ones as a set; a participant's own are untouched.
        const wiki = { participantId: null, serverLabel: "wiki", serverUrl: "https://wiki.example.com/mcp", ciphertext: null, toolList: null };
        const updated = await store.update(accountId, sessionId, { metadata: { team: "ops" }, credentials: [wiki] });
        const after = await store.loadHead(accountId, sessionId);
        assert(after?.session.metadata.team === "ops", "the update was not stored");
        assert(JSON.stringify(updated?.head) === JSON.stringify(after), "update returned a head that differs from the stored one");
        const entries = (await store.load(accountId, sessionId))!.credentials.map((credential) => `${credential.participantId ?? "shared"}:${credential.serverLabel}`).sort();
        assert(entries.join() === "p_amy:docs,shared:wiki", `after replacing the shared entries the session has ${entries.join()}`);
      },
    },
    {
      name: "16. an append that reports an MCP call settles its receipt in the same write, and one refused settles nothing",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const running = await store.append(accountId, sessionId, { entries: [messageEntry("call the docs")], schedule: true });
        const lease = running.granted;
        assert(lease, "the turn was not granted");
        assert(await store.startReceipt(accountId, sessionId, lease, receipt(lease, "kept")), "the first receipt was not started");
        assert(await store.startReceipt(accountId, sessionId, lease, receipt(lease, "late")), "the second receipt was not started");
        const reported = (key: string, output: string) => ({
          entries: [{ events: [{ type: "session.item.done", turn_id: lease.turnId, item: { type: "mcp_call", id: `mcp_${key}`, output } }] }],
          settleReceipts: [{ key: { turnId: lease.turnId, key }, settlement: { status: "succeeded" as const, result: { output, isError: false } } }],
        });
        const stale = await store.append(accountId, sessionId, { ...reported("late", "late"), lease: { turnId: lease.turnId, token: "not-the-token" } });
        assert(!stale.written, "a stale lease wrote");
        const written = await store.append(accountId, sessionId, { ...reported("kept", "found"), lease });
        assert(written.written, "the holder's append was not written");
        const loaded = await store.load(accountId, sessionId);
        const receipts = loaded?.receipts.map((stored) => `${stored.key}:${stored.status}:${JSON.stringify(stored.result)}`).sort().join(" ");
        assert(
          receipts === `kept:succeeded:${JSON.stringify({ output: "found", isError: false })} late:started:null`,
          `the receipts read ${receipts}`,
        );
      },
    },
    {
      name: "17. a compaction asked to follow the one its read saw is written only if that is still the latest",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        const said = await store.append(accountId, sessionId, { entries: [{ events: [{ type: "session.item.done", turn_id: null, item: { type: "message", role: "user", content: "one" } }] }] });
        const from = said.events[0]!.sequence;
        const compaction = (id: string): AppendEntry => ({
          events: [{ type: "session.compaction", turn_id: null, item: { type: "compaction", id, encrypted_content: `rally1.${id}` }, from_sequence: from } satisfies CompactionEvent],
        });
        const cost = { costMicro: 5, participant: null };
        const first = await store.append(accountId, sessionId, { entries: [compaction("cmp_1")], ifLatestCompaction: null, addCost: cost });
        assert(first.written, "a compaction over none was not written");
        // Read before `cmp_1` was written: it has been superseded, and writes nothing, its cost included.
        const late = await store.append(accountId, sessionId, { entries: [compaction("cmp_2")], ifLatestCompaction: null, addCost: cost });
        assert(!late.written, "a compaction over one written since its read was written");
        const loaded = await store.load(accountId, sessionId);
        assert(loaded?.items[0]?.id === "cmp_1", `load read ${String(loaded?.items[0]?.id)} first`);
        assert(loaded.session.usageCostMicro === 5, `the session's usage is ${loaded.session.usageCostMicro} micro-dollars, not 5`);
        const next = await store.append(accountId, sessionId, { entries: [compaction("cmp_3")], ifLatestCompaction: first.events[0]!.sequence });
        assert(next.written, "a compaction over the latest was not written");
      },
    },
    {
      name: "18. load returns each item's turn id, where each turn started, and which steers were requeued",
      async check() {
        const store = makeStore();
        const { accountId, sessionId } = await newSession(store);
        // A steer with no turn of its author's running is requeued as its own turn.
        const asked = steerEntry("Atlas, a line about the sea.");
        const started = await store.append(accountId, sessionId, { entries: [asked], schedule: true });
        const turnId = asked.turn!.id;
        const created = started.events.find((event) => event.type === "session.turn.created");
        const requeued = started.events.find((event) => event.type === "session.message.requeued");
        assert(created && requeued, "the steer was not requeued as a turn that started");
        await store.append(accountId, sessionId, { entries: [{ events: [{ type: "session.item.done", turn_id: turnId, item: { type: "message", role: "assistant", content: "The sea is wide." } }] }] });
        const loaded = await store.load(accountId, sessionId);
        const turns = (loaded?.items ?? []).map((item) => item.turn_id ?? null);
        assert(JSON.stringify(turns) === JSON.stringify([null, turnId]), `load read turn ids ${JSON.stringify(turns)}`);
        const starts = loaded?.turnStarts ?? [];
        assert(starts.length === 1 && starts[0]!.sequence === created.sequence && starts[0]!.turnId === turnId && starts[0]!.messageId === asked.turn!.messageId && starts[0]!.messageSequence === loaded!.items[0]!.sequence, `load read turn starts ${JSON.stringify(starts)}, not turn ${turnId} at ${created.sequence} for ${String(asked.turn!.messageId)}`);
        // A respond names a message already stored, and is told from the message's own turn by its later sequence.
        const again: AppendEntry = { events: [], turn: { ...asked.turn!, id: mintId("turn") } };
        await store.append(accountId, sessionId, { entries: [again], schedule: false });
        const waiting = (await store.load(accountId, sessionId))?.queued ?? [];
        assert(waiting.length === 1 && waiting[0]!.messageSequence > loaded!.items[0]!.sequence, `a respond was queued at ${waiting[0]?.messageSequence}, not after its message at ${loaded!.items[0]!.sequence}`);
        // Once it starts, the same position tells it: with the first turn over, the write below hands it the session.
        await store.releaseTurn(accountId, sessionId, started.granted!, done);
        await store.append(accountId, sessionId, { entries: [], schedule: true });
        const respond = (await store.load(accountId, sessionId))?.turnStarts.find((start) => start.turnId === again.turn!.id);
        assert(respond?.messageSequence === waiting[0]!.messageSequence, `the respond started at ${respond?.messageSequence}, not ${waiting[0]!.messageSequence}`);
        assert(loaded?.requeued.length === 1 && loaded.requeued[0]!.messageId === asked.turn!.messageId && loaded.requeued[0]!.turnId === turnId, `load read requeued ${JSON.stringify(loaded?.requeued)}`);
      },
    },
  ];
}
