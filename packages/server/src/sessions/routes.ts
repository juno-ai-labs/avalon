import type { AnyTool } from "@rally/contracts";
import { CreateSessionSchema, PutParticipantSchema, UpdateSessionSchema } from "@rally/contracts";
import type { RequestContext } from "../context";
import { readJson } from "../context";
import { RallyError, fromZodError, invalidField, jsonResponse } from "../errors";
import { mintId } from "../ids";
import { costToMicro } from "../money";
import { checkAuthors, normalizeInput } from "../room";
import type { CredentialRecord, ParticipantRecord, ScheduledWrite, SessionStore } from "../store/types";
import { checkRoom, participantView, sessionView, splitTools } from "./definitions";
import { handleEvents, runGranted } from "./events";
import { EventSink } from "./sink";

const notFound = () => new RallyError(404, "session_not_found", "No session with this id exists for this account.");

/** Every `/v1/sessions` route. Without a store they answer 404 `sessions_not_configured`. */
export async function handleSessionRoute(request: Request, path: string, url: URL, context: RequestContext): Promise<Response> {
  const store = context.config.store?.(context.env);
  if (!store) {
    throw new RallyError(404, "sessions_not_configured", "This deployment has no session store. The stateless endpoint, POST /v1/responses, works without one.");
  }
  const method = request.method;
  const parts = path.split("/").slice(3).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      // Malformed percent-encoding names no session or participant.
      throw new RallyError(404, "not_found", `${method} ${path} is not a Rally route.`);
    }
  });
  const [sessionId, sub, participantId, extra] = parts;
  if (sessionId === undefined) {
    if (method === "POST") return createSession(request, store, context);
    throw methodNotAllowed(method, path);
  }
  if (sub === undefined) {
    if (method === "GET") return readSession(store, context, sessionId);
    if (method === "POST") return updateSession(request, store, context, sessionId);
    if (method === "DELETE") {
      if (!(await store.delete(context.caller.accountId, sessionId))) throw notFound();
      return jsonResponse({ id: sessionId, object: "session.deleted", deleted: true });
    }
    throw methodNotAllowed(method, path);
  }
  if (sub === "events" && participantId === undefined) {
    if (method === "POST") return handleEvents(request, sessionId, store, context);
    if (method === "GET") return listEvents(url, store, context, sessionId);
    throw methodNotAllowed(method, path);
  }
  if (sub === "participants" && participantId !== undefined && extra === undefined) {
    if (method === "PUT") return putParticipant(request, store, context, sessionId, participantId);
    if (method === "DELETE") {
      const removed = await store.removeParticipant(context.caller.accountId, sessionId, participantId);
      if (removed === null) throw new RallyError(404, "participant_not_found", "No such participant is in this session.");
      const events = await carryGranted(context, store, sessionId, removed);
      return jsonResponse({ id: participantId, object: "session.participant.deleted", deleted: true, events });
    }
    throw methodNotAllowed(method, path);
  }
  throw new RallyError(404, "not_found", `${method} ${path} is not a Rally route.`);
}

/**
 * Runs the queued turn a write handed this request (a cancelled holder, a
 * raised budget), as an events request runs the turn it holds, and returns
 * every event stored: the write's own, then the turn's, then any error.
 */
async function carryGranted(context: RequestContext, store: SessionStore, sessionId: string, write: ScheduledWrite): Promise<Record<string, unknown>[]> {
  if (!write.granted) return write.events;
  const sink = new EventSink(false);
  await sink.stored(write.events);
  try {
    await runGranted(context, store, sessionId, sink, write.granted);
  } catch (error) {
    await sink.failed(error);
  }
  return ((await sink.json().json()) as { data: Record<string, unknown>[] }).data;
}

function methodNotAllowed(method: string, path: string): RallyError {
  return new RallyError(405, "method_not_allowed", `${method} is not accepted on ${path}.`);
}

async function readSession(store: SessionStore, context: RequestContext, sessionId: string): Promise<Response> {
  const loaded = await store.load(context.caller.accountId, sessionId);
  if (!loaded) throw notFound();
  return jsonResponse(sessionView(loaded));
}

async function createSession(request: Request, store: SessionStore, context: RequestContext): Promise<Response> {
  const parsed = CreateSessionSchema.safeParse(await readJson(request));
  if (!parsed.success) throw fromZodError(parsed.error);
  const body = parsed.data;
  const ids = new Set<string>();
  (body.participants ?? []).forEach((participant, index) => {
    if (ids.has(participant.id)) throw invalidField(`participants[${index}].id`, "appears twice in the roster.");
    ids.add(participant.id);
  });
  checkRoom(body.agent.tools ?? [], (body.participants ?? []).map((participant) => ({ ...participant, tools: participant.tools ?? [] })), context);
  const id = mintId("sess");
  const agentTools = await splitTools(body.agent.tools ?? [], null, "agent.tools", context, id);
  const credentials: CredentialRecord[] = [...agentTools.credentials];
  const participants: ParticipantRecord[] = [];
  for (const [index, participant] of (body.participants ?? []).entries()) {
    const split = await splitTools(participant.tools ?? [], participant.id, `participants[${index}].tools`, context, id);
    credentials.push(...split.credentials);
    participants.push({
      id: participant.id,
      name: participant.name,
      instructions: participant.instructions ?? null,
      tools: split.stored,
      metadata: participant.metadata ?? {},
    });
  }
  const items = normalizeInput(body.items ?? []);
  checkAuthors(items, ids);
  await store.create({
    id,
    accountId: context.caller.accountId,
    agent: { ...body.agent, tools: agentTools.stored },
    budgetLimitMicro: body.budget ? costToMicro(body.budget.limit) : null,
    metadata: body.metadata ?? {},
    participants,
    credentials,
    items,
  });
  const loaded = await store.load(context.caller.accountId, id);
  if (!loaded) throw notFound();
  return jsonResponse(sessionView(loaded));
}

async function updateSession(request: Request, store: SessionStore, context: RequestContext, sessionId: string): Promise<Response> {
  const parsed = UpdateSessionSchema.safeParse(await readJson(request));
  if (!parsed.success) throw fromZodError(parsed.error);
  const body = parsed.data;
  const accountId = context.caller.accountId;
  let agent: Record<string, unknown> | undefined;
  let credentials: CredentialRecord[] | undefined;
  if (body.agent) {
    const loaded = await store.load(accountId, sessionId);
    if (!loaded) throw notFound();
    checkRoom(body.agent.tools ?? [], loaded.participants, context);
    const split = await splitTools(body.agent.tools ?? [], null, "agent.tools", context, sessionId);
    agent = { ...body.agent, tools: split.stored };
    credentials = split.credentials;
  }
  const updated = await store.update(accountId, sessionId, {
    ...(agent ? { agent } : {}),
    ...(credentials ? { credentials } : {}),
    ...(body.budget !== undefined ? { budgetLimitMicro: body.budget === null ? null : costToMicro(body.budget.limit) } : {}),
    ...(body.metadata ? { metadata: body.metadata } : {}),
  });
  if (updated === null) throw notFound();
  // A raised budget can start the queued turn it held: its events, or the error that stopped it, are answered as a removal's are.
  const events = await carryGranted(context, store, sessionId, updated);
  const loaded = await store.load(accountId, sessionId);
  if (!loaded) throw notFound();
  return jsonResponse({ ...sessionView(loaded), events });
}

async function putParticipant(
  request: Request,
  store: SessionStore,
  context: RequestContext,
  sessionId: string,
  participantId: string,
): Promise<Response> {
  const parsed = PutParticipantSchema.safeParse(await readJson(request));
  if (!parsed.success) throw fromZodError(parsed.error);
  const body = parsed.data;
  const accountId = context.caller.accountId;
  const loaded = await store.load(accountId, sessionId);
  if (!loaded) throw notFound();
  const others = loaded.participants.filter((participant) => participant.id !== participantId);
  // The body is one participant: its tools are reported at `tools[i]`.
  checkRoom(
    ((loaded.session.agent as { tools?: AnyTool[] }).tools ?? []),
    [...others, { id: participantId, name: body.name, instructions: body.instructions ?? null, tools: body.tools ?? [] }],
    context,
    (index) => (index === others.length ? "tools" : `participants[${index}].tools`),
  );
  const split = await splitTools(body.tools ?? [], participantId, "tools", context, sessionId);
  const participant: ParticipantRecord = {
    id: participantId,
    name: body.name,
    instructions: body.instructions ?? null,
    tools: split.stored,
    metadata: body.metadata ?? {},
  };
  const events = await store.putParticipant(accountId, sessionId, participant, split.credentials);
  if (events === null) throw notFound();
  return jsonResponse({ ...participantView(participant), events });
}

async function listEvents(url: URL, store: SessionStore, context: RequestContext, sessionId: string): Promise<Response> {
  const after = readCount(url, "after") ?? 0;
  const limit = readCount(url, "limit");
  // One row past the page, in the same read, says whether more follow.
  const read = await store.listEvents(context.caller.accountId, sessionId, after, limit === null ? null : limit + 1);
  if (read === null) throw notFound();
  const events = limit === null ? read : read.slice(0, limit);
  return jsonResponse({
    object: "list",
    data: events,
    last_sequence: events.at(-1)?.sequence ?? after,
    has_more: events.length < read.length,
  });
}

function readCount(url: URL, name: string): number | null {
  const value = url.searchParams.get(name);
  if (value === null) return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw invalidField(name, "must be a whole number of zero or more.");
  return number;
}
