import { describe, expect, inject, it } from "vitest";
import type { FunctionCall, ItemDoneEvent, McpCall, OutputMessage, SessionEvent } from "../../src/index";
import { RallyError } from "../../src/index";
import { collect, testClient } from "./client";

const rally = testClient();
const MODEL = "test/model";

function items(events: readonly SessionEvent[]): ItemDoneEvent["item"][] {
  return events.flatMap((event) => (event.type === "session.item.done" ? [event.item] : []));
}

function types(events: readonly SessionEvent[]): string[] {
  return events.map((event) => event.type);
}

function agentText(events: readonly SessionEvent[]): string[] {
  return items(events).flatMap((item) =>
    item.type === "message" && item.role === "assistant" ? (item as OutputMessage).content.map((part) => (part.type === "output_text" ? part.text : "")) : [],
  );
}

describe("sessions", () => {
  it("7. runs a session's lifecycle: create, get, update, add and remove a participant, delete", async () => {
    const created = await rally.sessions.create({
      agent: { model: MODEL, instructions: "Keep answers short." },
      participants: [{ id: "p_ann", name: "Ann" }],
      metadata: { team: "growth" },
    });
    expect(created).toMatchObject({ object: "session", status: "idle", last_sequence: 0, metadata: { team: "growth" }, budget: null });
    expect(created.participants.map((participant) => participant.id)).toEqual(["p_ann"]);

    const read = await rally.sessions.retrieve(created.id);
    expect(read).toMatchObject({ id: created.id, agent: { model: MODEL, instructions: "Keep answers short." } });

    const updated = await rally.sessions.update(created.id, { metadata: { team: "platform" }, budget: { limit: 2.5 } });
    expect(updated).toMatchObject({ metadata: { team: "platform" }, budget: { limit: 2.5, used: 0 } });
    expect(updated.events).toEqual([]);

    const added = await rally.sessions.participants.put(created.id, "p_bob", { name: "Bob", metadata: { role: "pm" } });
    expect(added).toMatchObject({ id: "p_bob", object: "session.participant", name: "Bob", metadata: { role: "pm" } });
    expect(types(added.events)).toEqual(["session.participant.joined"]);

    const replaced = await rally.sessions.participants.put(created.id, "p_bob", { name: "Robert" });
    expect(replaced).toMatchObject({ name: "Robert", metadata: {} });
    expect(types(replaced.events)).toEqual(["session.participant.updated"]);
    expect((await rally.sessions.retrieve(created.id)).participants.map((participant) => participant.name)).toEqual(["Ann", "Robert"]);

    const removed = await rally.sessions.participants.delete(created.id, "p_bob");
    expect(removed).toMatchObject({ id: "p_bob", object: "session.participant.deleted", deleted: true });
    expect(types(removed.events)).toEqual(["session.participant.left"]);
    expect((await rally.sessions.retrieve(created.id)).participants.map((participant) => participant.id)).toEqual(["p_ann"]);

    expect(await rally.sessions.delete(created.id)).toEqual({ id: created.id, object: "session.deleted", deleted: true });
    const gone = await rally.sessions.retrieve(created.id).catch((error: unknown) => error);
    expect(gone).toBeInstanceOf(RallyError);
    expect(gone).toMatchObject({ status: 404, code: "session_not_found", type: "not_found_error" });
  });

  it("8. runs a participant's MCP tool with their own token, then answers with the result", async () => {
    const { mcpUrl } = inject("rally");
    const session = await rally.sessions.create({
      agent: { model: MODEL },
      participants: [
        { id: "p_ann", name: "Ann", tools: [{ type: "mcp", server_label: "calc", server_url: mcpUrl, authorization: "tok_ann_test" }] },
        { id: "p_bob", name: "Bob" },
      ],
    });
    expect(session.participants[0]?.tools).toEqual([{ type: "mcp", server_label: "calc", server_url: mcpUrl }]);

    const added = await rally.sessions.events.create(session.id, {
      events: [{ type: "session.input.message", author: "p_ann", content: 'call add {"a":2,"b":3}' }],
    });
    const call = items(added.data).find((item): item is McpCall => item.type === "mcp_call");
    expect(call).toMatchObject({ server_label: "calc", name: "add", on_behalf_of: "p_ann", credential: "participant", output: "5", error: null });
    expect(agentText(added.data)).toEqual(["Result: 5"]);

    const whoami = await rally.sessions.events.create(session.id, {
      events: [{ type: "session.input.message", author: "p_ann", content: "call whoami" }],
    });
    expect(items(whoami.data).find((item) => item.type === "mcp_call")).toMatchObject({ name: "whoami", output: "Bearer tok_ann_test" });
  });

  it("9. hands back a function call, waits in requires_action, and completes the turn from the posted result", async () => {
    const session = await rally.sessions.create({
      agent: { model: MODEL, tools: [{ type: "function", name: "lookup_order", parameters: { type: "object", properties: { id: { type: "string" } } } }] },
      participants: [
        { id: "p_ann", name: "Ann" },
        { id: "p_bob", name: "Bob" },
      ],
    });

    const asked = await rally.sessions.events.create(session.id, {
      events: [{ type: "session.input.message", author: "p_bob", content: 'call lookup_order {"id":"A-17"}' }],
    });
    const call = items(asked.data).find((item): item is FunctionCall => item.type === "function_call");
    expect(call).toMatchObject({ name: "lookup_order", arguments: '{"id":"A-17"}', on_behalf_of: "p_bob" });
    const waiting = asked.data.at(-1);
    expect(waiting?.type).toBe("session.requires_action");
    expect(waiting?.type === "session.requires_action" ? waiting.call_ids.map((entry) => entry.call_id) : []).toEqual([call!.call_id]);
    expect((await rally.sessions.retrieve(session.id)).status).toBe("requires_action");

    const answered = await rally.sessions.events.create(session.id, {
      events: [{ type: "session.input.tool_result", call_id: call!.call_id, output: "shipped" }],
    });
    expect(items(answered.data)[0]).toMatchObject({ type: "function_call_output", call_id: call!.call_id, output: "shipped" });
    expect(agentText(answered.data)).toEqual(["Result: shipped"]);
    expect(types(answered.data).slice(-2)).toEqual(["session.turn.completed", "session.idle"]);
    expect((await rally.sessions.retrieve(session.id)).status).toBe("idle");
  });

  it("10. streams a turn's events and lists stored events after a sequence", async () => {
    const session = await rally.sessions.create({ agent: { model: MODEL }, participants: [{ id: "p_ann", name: "Ann" }] });

    const stream = await rally.sessions.events.stream(session.id, {
      events: [{ type: "session.input.message", author: "p_ann", content: "plan the offsite" }],
    });
    const events = await collect(stream);

    const deltas = events.flatMap((event) => (event.type === "session.turn.output_text.delta" ? [event.delta] : []));
    // The scripted model echoes the message as Rally renders it, speaker attribution included.
    const [final] = agentText(events);
    expect(deltas.length).toBe(2);
    expect(final).toMatch(/^Echo: plan the offsite\b/u);
    expect(deltas.join("")).toBe(final);
    expect(types(events)).toContain("session.item.added");
    expect(types(events).at(-1)).toBe("session.idle");

    const stored = events.flatMap((event) => ("sequence" in event ? [event.sequence] : []));
    expect(stored).toEqual([1, 2, 3, 4, 5, 6]);

    const page = await rally.sessions.events.list(session.id, { after: 2, limit: 2 });
    expect(page.data.map((event) => event.sequence)).toEqual([3, 4]);
    expect(page).toMatchObject({ object: "list", last_sequence: 4, has_more: true });
    const rest = await rally.sessions.events.list(session.id, { after: page.last_sequence });
    expect(rest.data.map((event) => event.type)).toEqual(["session.turn.completed", "session.idle"]);
    expect(rest).toMatchObject({ last_sequence: 6, has_more: false });

    const all: number[] = [];
    for await (const event of rally.sessions.events.list(session.id, { after: 2, limit: 2 })) all.push(event.sequence);
    expect(all).toEqual([3, 4, 5, 6]);
  });
});
