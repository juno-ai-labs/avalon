import type { AddressingResult, Item, ResponsesRequest } from "@rally/contracts";
import { ResponsesRequestSchema } from "@rally/contracts";
import { decideAddressing } from "./addressing";
import type { RequestContext } from "./context";
import { readJson, recordUsage } from "./context";
import { RallyError, fromZodError, invalidField, jsonResponse, toErrorResponse, UpstreamError } from "./errors";
import { mintId } from "./ids";
import type { CallResult, LoopCall, LoopResult } from "./loop";
import { runLoop } from "./loop";
import { checkAuthors, normalizeInput, renderForModel, trailingMessages } from "./room";
import { SseWriter } from "./sse";
import type { ToolCatalog } from "./tools";
import { authorize, buildCatalog, refusalMessage, refusalOutput, upstreamFunctionTools } from "./tools";
import type { UpstreamUsage } from "./upstream";
import { emptyUsage } from "./upstream";

/** Fields Rally reads or sets itself; every other request field goes upstream unchanged. */
const RALLY_REQUEST_FIELDS = [
  "participants",
  "addressing",
  "input",
  "stream",
  "tools",
  "instructions",
  "store",
  "previous_response_id",
] as const;

interface Prepared {
  body: ResponsesRequest;
  items: Item[];
  multiParty: boolean;
  participants: { id: string; name: string; instructions?: string | undefined; tools: NonNullable<ResponsesRequest["tools"]> }[];
  names: Map<string, string>;
  catalog: ToolCatalog;
}

/** Validates a stateless request: the refusals by name, the roster and the tools. */
export function prepareResponsesRequest(raw: unknown): Prepared {
  const parsed = ResponsesRequestSchema.safeParse(raw);
  if (!parsed.success) throw fromZodError(parsed.error);
  const body = parsed.data;
  if (body.store === true) {
    throw new RallyError(400, "stateless_only", "store: this endpoint is stateless and stores nothing. Use a session to keep a conversation.", "store");
  }
  if (body.previous_response_id !== undefined && body.previous_response_id !== null) {
    throw new RallyError(400, "stateless_only", "previous_response_id: this endpoint is stateless. Send the transcript in input, or use a session.", "previous_response_id");
  }
  if ("context_management" in body) {
    throw new RallyError(400, "unsupported_field", "context_management: compact a transcript with POST /v1/responses/compact instead.", "context_management");
  }
  const participants = (body.participants ?? []).map((participant) => ({
    id: participant.id,
    name: participant.name,
    instructions: participant.instructions,
    tools: participant.tools ?? [],
  }));
  const ids = new Set<string>();
  participants.forEach((participant, index) => {
    if (ids.has(participant.id)) throw invalidField(`participants[${index}].id`, "appears twice in the roster.");
    ids.add(participant.id);
  });
  const items = normalizeInput(body.input);
  checkAuthors(items, ids);
  const catalog = buildCatalog(body.tools ?? [], participants, { sessions: false });
  return {
    body,
    items,
    multiParty: body.participants !== undefined,
    participants,
    names: new Map(participants.map((participant) => [participant.id, participant.name])),
    catalog,
  };
}

/**
 * Who a continued turn acts for: the `on_behalf_of` of the function calls the
 * trailing outputs answer, never worked out again from the messages.
 */
function continuationActor(prepared: Prepared): { acting: string | null } | null {
  const { items, multiParty } = prepared;
  if (items.at(-1)?.type !== "function_call_output") return null;
  const callIds: string[] = [];
  for (let index = items.length - 1; index >= 0 && items[index]?.type === "function_call_output"; index -= 1) {
    callIds.push(String(items[index]!.call_id));
  }
  let acting: string | null | undefined;
  for (const callId of callIds) {
    const index = items.findLastIndex((item) => item.type === "function_call" && item.call_id === callId);
    if (index === -1) continue;
    const call = items[index]!;
    if (!multiParty) continue;
    if (!("on_behalf_of" in call) || (call.on_behalf_of !== null && typeof call.on_behalf_of !== "string")) {
      throw invalidField(`input[${index}].on_behalf_of`, "a function call being continued must carry the on_behalf_of Rally returned with it.");
    }
    const value = call.on_behalf_of as string | null;
    if (acting !== undefined && acting !== value) {
      throw invalidField(`input[${index}].on_behalf_of`, "the calls being continued act for different participants; one turn acts for one person.");
    }
    acting = value;
  }
  return { acting: acting ?? null };
}

export async function handleResponses(request: Request, context: RequestContext): Promise<Response> {
  const prepared = prepareResponsesRequest(await readJson(request));
  const { body, items, multiParty, participants, names, catalog } = prepared;
  const tools = upstreamFunctionTools(catalog, names);
  const base = {
    id: mintId("resp"),
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model: body.model,
    ...responseSettings(body, tools),
  };
  const responseId = base.id;

  let acting: string | null = null;
  let addressing: AddressingResult | undefined;
  let addressingCost = 0;
  const continued = continuationActor(prepared);
  if (continued) {
    acting = continued.acting;
  } else {
    const trailing = trailingMessages(items);
    const mode = body.addressing?.mode ?? (participants.length >= 2 ? "auto" : "always");
    if (trailing.length > 0) {
      const outcome = await decideAddressing({
        upstream: context.upstream,
        mode,
        model: body.addressing?.model,
        agentName: body.addressing?.agent_name,
        participants,
        items,
        messages: trailing,
        signal: context.signal,
      });
      addressingCost = outcome.cost;
      if (outcome.source !== "forced" && outcome.model) {
        await recordUsage(context, {
          kind: "decision",
          model: outcome.model,
          cost: outcome.cost,
          inputTokens: outcome.inputTokens,
          outputTokens: outcome.outputTokens,
          participant: null,
          responseId,
        });
      }
      const replying = trailing.map((message, position) => ({ message, position })).filter(({ position }) => outcome.replies[position]);
      const chosen = replying.at(-1) ?? { message: trailing.at(-1)!, position: trailing.length - 1 };
      addressing = {
        decision: outcome.decisions[chosen.position]!,
        source: outcome.source,
        ...(outcome.model ? { model: outcome.model } : {}),
      };
      if (replying.length === 0) {
        const reason = outcome.source === "forced" ? "forced" : outcome.decisions.includes("unclear") ? "unclear" : "people";
        return noReplyResponse({ base, reason, addressing, addressingCost, stream: body.stream === true });
      }
      acting = typeof chosen.message.item.author === "string" ? chosen.message.item.author : null;
    }
  }

  const rendered = renderForModel({
    items,
    participants,
    acting,
    instructions: body.instructions,
    agentName: body.addressing?.agent_name,
    multiParty,
  });
  const upstreamBody: Record<string, unknown> = { ...body };
  for (const field of RALLY_REQUEST_FIELDS) delete upstreamBody[field];
  if (rendered.instructions !== undefined) upstreamBody.instructions = rendered.instructions;
  if (tools.length > 0) upstreamBody.tools = tools;

  const stream = body.stream === true ? new StatelessStream(base, addressing) : null;
  const run = async (): Promise<Record<string, unknown>> => {
    const result = await runLoop({
      upstream: context.upstream,
      body: upstreamBody,
      input: rendered.input,
      signal: context.signal,
      hooks: {
        dispose: async (calls) => Promise.all(calls.map((call) => disposeCall(call, { context, catalog, names, acting, multiParty }))),
        onItemAdded: async (item) => stream?.itemAdded(item),
        onTextDelta: async (itemId, contentIndex, delta) => stream?.textDelta(itemId, contentIndex, delta),
        onItemDone: async (item) => stream?.itemDone(item),
        afterModelCall: async (usage) => {
          const verdict = await recordUsage(context, {
            kind: "inference",
            model: usage.model,
            cost: usage.cost,
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            participant: acting,
            responseId,
          });
          return verdict;
        },
      },
    });
    return finalResponse(base, result, { addressing, addressingCost, acting, multiParty });
  };

  if (!stream) {
    try {
      return jsonResponse(await run());
    } catch (error) {
      return toErrorResponse(error);
    }
  }
  void (async () => {
    await stream.start();
    try {
      await stream.complete(await run());
    } catch (error) {
      await stream.fail(error);
    }
  })();
  return stream.response;
}

interface DisposeContext {
  context: RequestContext;
  catalog: ToolCatalog;
  names: Map<string, string>;
  acting: string | null;
  multiParty: boolean;
}

/** A stateless call is either handed to the developer or refused here. */
async function disposeCall(call: LoopCall, input: DisposeContext): Promise<CallResult> {
  const speaker = input.acting === null ? null : input.names.get(input.acting) ?? input.acting;
  const refuse = (code: string, message: string): CallResult => {
    const item: Item = {
      type: "rally:refused_call",
      id: mintId("rc"),
      call_id: call.callId,
      name: call.name,
      arguments: call.arguments,
      on_behalf_of: input.acting,
      code,
      message,
    };
    return { visible: [item], output: refusalOutput(code, message) };
  };
  const entry = input.catalog.functions.get(call.name);
  if (entry) {
    const verdict = authorize(entry, input.acting, input.names);
    if (!verdict.allowed) {
      return refuse(verdict.code, refusalMessage(verdict.code, { tool: call.name, owners: verdict.owners, speaker }));
    }
  }
  let args = call.arguments;
  if (input.context.config.beforeToolCall) {
    const decision = await input.context.config.beforeToolCall(
      { accountId: input.context.caller.accountId, name: call.name, kind: "function", arguments: args, onBehalfOf: input.acting },
      input.context.env,
    );
    if (decision && "refuse" in decision) return refuse(decision.refuse.code, decision.refuse.message);
    if (decision && "arguments" in decision) args = decision.arguments;
  }
  const item: Item = {
    type: "function_call",
    id: typeof call.item.id === "string" ? call.item.id : mintId("fc"),
    call_id: call.callId,
    name: call.name,
    arguments: args,
    status: "completed",
    ...(input.multiParty ? { on_behalf_of: input.acting } : {}),
  };
  return { visible: [item], pending: [item] };
}

/**
 * The settings an Open Responses response object must report, echoed from the
 * request, with the Responses defaults for any the request left out. Rally
 * stores nothing and runs nothing in the background, so `store` and
 * `background` are always false and `previous_response_id` always null.
 * `tools` are the tools the model was shown, personal ones with their note.
 */
function responseSettings(body: ResponsesRequest, tools: Record<string, unknown>[]): Record<string, unknown> {
  const setting = (name: string, fallback: unknown): unknown => body[name] ?? fallback;
  return {
    previous_response_id: null,
    instructions: body.instructions ?? null,
    tools: tools.map((tool) => ({ description: null, parameters: null, strict: null, ...tool })),
    tool_choice: setting("tool_choice", "auto"),
    truncation: setting("truncation", "disabled"),
    parallel_tool_calls: setting("parallel_tool_calls", true),
    text: setting("text", { format: { type: "text" } }),
    top_p: setting("top_p", 1),
    presence_penalty: setting("presence_penalty", 0),
    frequency_penalty: setting("frequency_penalty", 0),
    top_logprobs: setting("top_logprobs", 0),
    temperature: setting("temperature", 1),
    reasoning: setting("reasoning", null),
    max_output_tokens: setting("max_output_tokens", null),
    max_tool_calls: setting("max_tool_calls", null),
    store: false,
    background: false,
    service_tier: setting("service_tier", "default"),
    metadata: setting("metadata", {}),
    safety_identifier: setting("safety_identifier", null),
    prompt_cache_key: setting("prompt_cache_key", null),
  };
}

/** Usage in the Open Responses shape, with Rally's cost beside it. */
export function responseUsage(usage: UpstreamUsage, addressingCost: number): Record<string, unknown> {
  return {
    input_tokens: usage.input_tokens,
    input_tokens_details: { cached_tokens: usage.cached_tokens },
    output_tokens: usage.output_tokens,
    output_tokens_details: { reasoning_tokens: usage.reasoning_tokens },
    total_tokens: usage.total_tokens,
    cost: usage.cost + addressingCost,
    cost_details: { upstream_inference_cost: usage.cost, addressing_cost: addressingCost },
  };
}

function finalResponse(
  base: Record<string, unknown>,
  result: LoopResult,
  extra: { addressing: AddressingResult | undefined; addressingCost: number; acting: string | null; multiParty: boolean },
): Record<string, unknown> {
  const incomplete = result.status === "incomplete" || result.status === "stopped";
  return {
    ...base,
    status: incomplete ? "incomplete" : "completed",
    completed_at: incomplete ? null : Math.floor(Date.now() / 1000),
    error: null,
    incomplete_details: incomplete ? { reason: result.incompleteReason ?? "stopped" } : null,
    output: result.output,
    ...(extra.addressing ? { addressing: extra.addressing } : {}),
    usage: {
      ...responseUsage(result.usage, extra.addressingCost),
      ...(extra.multiParty ? { participant: extra.acting } : {}),
    },
  };
}

function noReplyResponse(input: {
  base: Record<string, unknown>;
  reason: string;
  addressing: AddressingResult;
  addressingCost: number;
  stream: boolean;
}): Response {
  const response = {
    ...input.base,
    status: "completed",
    completed_at: Math.floor(Date.now() / 1000),
    error: null,
    incomplete_details: null,
    output: [{ type: "rally:no_reply", id: mintId("nr"), reason: input.reason }],
    addressing: input.addressing,
    usage: { ...responseUsage(emptyUsage(), input.addressingCost), participant: null },
  };
  if (!input.stream) return jsonResponse(response);
  const stream = new StatelessStream(input.base, input.addressing);
  void (async () => {
    await stream.start();
    for (const item of response.output) {
      await stream.itemAdded(item);
      await stream.itemDone(item);
    }
    await stream.complete(response);
  })();
  return stream.response;
}

/**
 * The OpenAI Responses streaming events, written from the loop's callbacks so
 * a turn of several model calls reads as one response. One Rally event,
 * `rally:addressing.decided`, follows `response.created` when addressing was
 * decided.
 */
class StatelessStream {
  private readonly writer = new SseWriter();
  private sequence = 0;
  private readonly indexes = new Map<string, number>();
  private readonly texts = new Map<string, Map<number, string>>();
  private next = 0;

  constructor(
    private readonly base: Record<string, unknown>,
    private readonly addressing: AddressingResult | undefined,
  ) {}

  get response(): Response {
    return this.writer.response;
  }

  private send(type: string, data: Record<string, unknown>): Promise<void> {
    return this.writer.send(type, { type, sequence_number: this.sequence++, ...data });
  }

  async start(): Promise<void> {
    const response = { ...this.base, status: "in_progress", completed_at: null, error: null, incomplete_details: null, output: [], usage: null };
    await this.send("response.created", { response });
    if (this.addressing && this.addressing.source !== "forced") {
      await this.send("rally:addressing.decided", { addressing: this.addressing });
    }
    await this.send("response.in_progress", { response });
  }

  private indexOf(item: Item): number {
    const id = String(item.id ?? item.call_id ?? "");
    const known = this.indexes.get(id);
    if (known !== undefined) return known;
    const index = this.next++;
    this.indexes.set(id, index);
    return index;
  }

  async itemAdded(item: Item): Promise<void> {
    const outputIndex = this.indexOf(item);
    const shown = item.type === "message" ? { ...item, content: [], status: "in_progress" } : item;
    await this.send("response.output_item.added", { output_index: outputIndex, item: shown });
  }

  async textDelta(itemId: string, contentIndex: number, delta: string): Promise<void> {
    const outputIndex = this.indexes.get(itemId) ?? 0;
    let parts = this.texts.get(itemId);
    if (!parts) {
      parts = new Map();
      this.texts.set(itemId, parts);
    }
    if (!parts.has(contentIndex)) {
      parts.set(contentIndex, "");
      await this.send("response.content_part.added", {
        item_id: itemId,
        output_index: outputIndex,
        content_index: contentIndex,
        part: { type: "output_text", text: "", annotations: [] },
      });
    }
    parts.set(contentIndex, `${parts.get(contentIndex)}${delta}`);
    await this.send("response.output_text.delta", {
      item_id: itemId,
      output_index: outputIndex,
      content_index: contentIndex,
      delta,
      logprobs: [],
    });
  }

  async itemDone(item: Item): Promise<void> {
    const outputIndex = this.indexOf(item);
    const itemId = String(item.id ?? "");
    if (item.type === "message" && Array.isArray(item.content)) {
      const parts = item.content as { type?: string; text?: string }[];
      for (const [contentIndex, part] of parts.entries()) {
        if (part.type !== "output_text") continue;
        if (!this.texts.get(itemId)?.has(contentIndex)) {
          await this.send("response.content_part.added", {
            item_id: itemId,
            output_index: outputIndex,
            content_index: contentIndex,
            part: { type: "output_text", text: "", annotations: [] },
          });
        }
        await this.send("response.output_text.done", {
          item_id: itemId,
          output_index: outputIndex,
          content_index: contentIndex,
          text: part.text ?? "",
          logprobs: [],
        });
        await this.send("response.content_part.done", { item_id: itemId, output_index: outputIndex, content_index: contentIndex, part });
      }
    }
    if (item.type === "function_call") {
      await this.send("response.function_call_arguments.delta", { item_id: itemId, output_index: outputIndex, delta: item.arguments });
      await this.send("response.function_call_arguments.done", { item_id: itemId, output_index: outputIndex, arguments: item.arguments });
    }
    await this.send("response.output_item.done", { output_index: outputIndex, item });
  }

  async complete(response: Record<string, unknown>): Promise<void> {
    await this.send(response.status === "incomplete" ? "response.incomplete" : "response.completed", { response });
    await this.writer.close();
  }

  async fail(error: unknown): Promise<void> {
    const rally = error instanceof UpstreamError ? error.toRallyError() : error instanceof RallyError ? error : null;
    const code = rally?.code ?? "internal_error";
    const message = rally?.message ?? "Rally failed while handling this request.";
    await this.send("response.failed", {
      response: { ...this.base, status: "failed", completed_at: null, incomplete_details: null, output: [], usage: null, error: { code, message } },
    });
    await this.writer.close();
  }
}
