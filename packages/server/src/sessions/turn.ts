import type { AnyTool, Item } from "@rally/contracts";
import type { RequestContext } from "../context";
import { recordUsage } from "../context";
import { RallyError, UpstreamError } from "../errors";
import { mintId } from "../ids";
import type { CallResult, LoopCall, LoopResult } from "../loop";
import { runLoop } from "../loop";
import { renderForModel } from "../room";
import type {
  LoadedSession,
  Lease,
  NewEvent,
  PendingCallRecord,
  ReceiptRecord,
  SessionStore,
  StoredEvent,
  TurnRecord,
} from "../store/types";
import type { McpEntry, ToolCatalog } from "../tools";
import { CODE_TOOL_NAME, authorize, buildCatalog, ownerNames, refusalMessage, refusalOutput, upstreamFunctionTools } from "../tools";
import { openSecret, secretHeaders } from "./credentials";
import type { McpToolDefinition } from "./mcp";
import { McpClient, McpFailure, mcpFunctionName } from "./mcp";
import type { EventSink } from "./sink";

/** Proposed: renew the lease every 5 seconds (PRD open question 2). */
export const DEFAULT_RENEW_MS = 5_000;

/** What a turn runs against: the session as the request knows it. */
export interface TurnState {
  session: LoadedSession["session"];
  participants: LoadedSession["participants"];
  credentials: LoadedSession["credentials"];
  items: (Item & { sequence: number })[];
  turn: TurnRecord;
  pendingCalls: PendingCallRecord[];
  receipts: ReceiptRecord[];
  lastSequence: number;
}

export interface TurnRun {
  context: RequestContext;
  store: SessionStore;
  sessionId: string;
  sink: EventSink;
}

/** A program's tool call in Code Mode, settled by the gateway. */
export interface ToolGateway {
  /** Runs an MCP call or a direct-call refusal now; returns its output. */
  call(name: string, args: string, callId: string): Promise<{ output: string; isError: boolean; pending?: false } | { pending: true }>;
}

/** Code Mode's entry point into a turn, supplied by `code-mode/` where a Worker Loader exists. */
export interface CodeRunner {
  run(input: {
    code: string;
    callId: string;
    turnId: string;
    receipts: ReceiptRecord[];
    pendingCalls: PendingCallRecord[];
    tools: { name: string; description?: string | undefined }[];
    gateway: ToolGateway;
    signal: AbortSignal;
  }): Promise<CodeOutcome>;
}

export type CodeOutcome =
  | { status: "returned"; output: string; isError: boolean }
  | { status: "waiting"; calls: { callId: string; name: string; arguments: string }[] };

class LostLease extends Error {
  constructor() {
    super("The turn lost its lease.");
    this.name = "LostLease";
  }
}

interface McpTool {
  label: string;
  tool: string;
  entry: McpEntry;
}

/**
 * Runs the turn this request holds, then each turn handed to it, until the
 * session is idle, waiting on the developer, or the lease is lost
 * (design steps 5 to 7).
 */
export async function carryTurns(run: TurnRun, lease: Lease, state: TurnState, codeRunner: CodeRunner | null): Promise<void> {
  let current: { lease: Lease; state: TurnState } | null = { lease, state };
  while (current) {
    const next = await runTurn(run, current.lease, current.state, codeRunner);
    if (!next) return;
    const loaded = await run.store.load(run.context.caller.accountId, run.sessionId);
    if (!loaded?.holder || loaded.holder.id !== next.turnId) return;
    current = { lease: next, state: stateFromLoaded(loaded, loaded.holder) };
  }
}

export function stateFromLoaded(loaded: LoadedSession, turn: TurnRecord): TurnState {
  return {
    session: loaded.session,
    participants: loaded.participants,
    credentials: loaded.credentials,
    items: loaded.items,
    turn,
    pendingCalls: loaded.pendingCalls,
    receipts: loaded.receipts,
    lastSequence: loaded.session.lastSequence,
  };
}

/** Runs one turn and releases it. Returns the next turn's lease when the release handed one over. */
async function runTurn(run: TurnRun, lease: Lease, state: TurnState, codeRunner: CodeRunner | null): Promise<Lease | null> {
  const { context, store, sessionId, sink } = run;
  const accountId = context.caller.accountId;
  const { turn } = state;
  const agent = turn.agent as { model: string; instructions?: string; tools?: AnyTool[]; addressing?: { agent_name?: string } } & Record<string, unknown>;
  const acting = turn.onBehalfOf;
  const names = new Map(state.participants.map((participant) => [participant.id, participant.name]));
  const speaker = acting === null ? null : names.get(acting) ?? acting;
  const roster = state.participants.map((participant) => ({
    id: participant.id,
    name: participant.name,
    instructions: participant.instructions ?? undefined,
    tools: participant.tools as AnyTool[],
  }));
  const catalog = buildCatalog(agent.tools ?? [], roster, { sessions: true });

  const controller = new AbortController();
  const onCallerGone = () => controller.abort();
  context.signal.addEventListener("abort", onCallerGone);
  const signal = controller.signal;
  let lost = false;
  let cancelRequested = false;
  let after = state.lastSequence;
  const steer: Item[] = [];
  const renewMs = context.config.turnLeaseRenewMs ?? DEFAULT_RENEW_MS;
  const timer = setInterval(() => {
    void store.renewTurn(accountId, sessionId, lease, after).then((renewal) => {
      if (!renewal.held) {
        lost = true;
        controller.abort();
        return;
      }
      if (renewal.cancelRequested) cancelRequested = true;
      for (const event of renewal.events) {
        after = Math.max(after, event.sequence);
        const item = event.item as Item | undefined;
        if (event.type === "session.item.done" && item?.role === "user" && item.delivery === "steer" && item.author === acting) {
          steer.push(item);
        }
      }
    }, () => undefined);
  }, renewMs);

  let unflushedCost = 0;
  const usage = { cost: 0, input_tokens: 0, output_tokens: 0 };
  let stopReason: "budget_reached" | "insufficient_credits" | null = null;
  const handedOut: Item[] = [];
  const handedOutIds = new Set<string>();
  const append = async (events: NewEvent[]): Promise<StoredEvent[]> => {
    const result = await store.append(accountId, sessionId, {
      entries: [{ events }],
      lease,
      ...(unflushedCost > 0 ? { addCost: { cost: unflushedCost, participant: acting } } : {}),
    });
    if (!result.written) {
      lost = true;
      controller.abort();
      throw new LostLease();
    }
    unflushedCost = 0;
    await sink.stored(result.events);
    return result.events;
  };

  const mcpClients = new Map<string, McpClient>();
  const clientFor = async (owner: string | null, label: string): Promise<McpClient | null> => {
    const key = `${owner ?? ""}\u0000${label}`;
    const cached = mcpClients.get(key);
    if (cached) return cached;
    const credential = await store.getCredential(accountId, sessionId, owner, label);
    if (!credential) return null;
    const secret = await openSecret(credential.ciphertext, context.config.credentialKey?.(context.env), {
      accountId,
      sessionId,
      owner,
      serverLabel: label,
      serverUrl: credential.serverUrl,
    });
    const client = new McpClient(credential.serverUrl, secretHeaders(secret), signal);
    mcpClients.set(key, client);
    return client;
  };

  try {
    const mcpTools = await listMcpTools({ state, catalog, agentTools: agent.tools ?? [], names, clientFor, store, accountId, sessionId });
    const codeAvailable = catalog.code && codeRunner !== null;
    const upstreamTools: Record<string, unknown>[] = [...upstreamFunctionTools(catalog, names), ...mcpTools.definitions];
    if (codeAvailable) upstreamTools.push(codeToolDefinition(upstreamTools));

    const renderInput = () => renderForModel({
      items: state.items.map(({ sequence: _sequence, ...item }) => item),
      participants: roster,
      acting,
      instructions: agent.instructions,
      agentName: agent.addressing?.agent_name,
      multiParty: true,
      mcpFunctionName,
    });
    const rendered = renderInput();
    const { tools: _tools, instructions: _instructions, addressing: _addressing, ...rest } = agent;
    const body: Record<string, unknown> = { ...rest };
    if (rendered.instructions !== undefined) body.instructions = rendered.instructions;
    if (upstreamTools.length > 0) body.tools = upstreamTools;

    const refuse = (call: LoopCall, code: string, message: string): CallResult => ({
      visible: [{
        type: "rally:refused_call",
        id: mintId("rc"),
        call_id: call.callId,
        name: call.name,
        arguments: call.arguments,
        on_behalf_of: acting,
        code,
        message,
      }],
      output: refusalOutput(code, message),
    });

    /** A direct or program call to an MCP tool: authorized, receipted, and made now. */
    const callMcp = async (callId: string, name: string, rawArgs: string, tool: McpTool, parentId?: string): Promise<{ item: Item; output: string; isError: boolean } | { refused: string; message: string }> => {
      const verdict = authorize(tool.entry, acting, names);
      if (!verdict.allowed) {
        return { refused: verdict.code, message: refusalMessage(verdict.code, { tool: name, owners: verdict.owners, speaker }) };
      }
      let args = rawArgs;
      if (context.config.beforeToolCall) {
        const decision = await context.config.beforeToolCall(
          { accountId, name, kind: "mcp", arguments: args, onBehalfOf: acting, sessionId, serverLabel: tool.label },
          context.env,
        );
        if (decision && "refuse" in decision) return { refused: decision.refuse.code, message: decision.refuse.message };
        if (decision && "arguments" in decision) args = decision.arguments;
      }
      const owner = verdict.credential === "participant" ? acting : null;
      const base = {
        type: "mcp_call",
        id: mintId("mcp"),
        call_id: callId,
        server_label: tool.label,
        name: tool.tool,
        arguments: args,
        on_behalf_of: acting,
        credential: verdict.credential,
        ...(parentId ? { parent_id: parentId } : {}),
      };
      let parsed: Record<string, unknown>;
      try {
        const value = JSON.parse(args) as unknown;
        parsed = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      } catch {
        const error = refusalOutput("invalid_arguments", `The arguments for \`${name}\` are not valid JSON. Fix them and call again.`);
        return { item: { ...base, output: null, error }, output: error, isError: true };
      }
      const client = await clientFor(owner, tool.label);
      if (!client) {
        return { refused: "tool_belongs_to_another_participant", message: refusalMessage("tool_belongs_to_another_participant", { tool: name, owners: ownerNames(tool.entry.owners, names), speaker }) };
      }
      const receiptKey = { turnId: turn.id, key: callId };
      if (!(await store.startReceipt(accountId, sessionId, lease, { ...receiptKey, kind: "mcp", callId, name }))) {
        throw new LostLease();
      }
      try {
        const result = await client.callTool(tool.tool, parsed);
        await store.settleReceipt(accountId, sessionId, receiptKey, { status: result.isError ? "failed" : "succeeded", result: { output: result.output, isError: result.isError } });
        return {
          item: { ...base, output: result.isError ? null : result.output, error: result.isError ? result.output : null },
          output: result.output,
          isError: result.isError,
        };
      } catch (error) {
        if (!(error instanceof McpFailure)) throw error;
        let code: string;
        let status: "not_run" | "unknown" | "failed";
        if (error.kind === "unreachable") {
          code = "mcp_server_unreachable";
          status = "not_run";
        } else if (error.kind === "unknown") {
          code = "mcp_call_outcome_unknown";
          status = "unknown";
        } else if (error.kind === "rejected") {
          code = owner === null ? "credential_rejected_shared" : "credential_rejected";
          status = "not_run";
          await append([{ type: "session.credential.rejected", turn_id: turn.id, participant_id: owner, server_label: tool.label }]);
        } else {
          const output = refusalOutput("mcp_error", `The \`${tool.label}\` server returned an error for \`${name}\`: ${error.message}`);
          await store.settleReceipt(accountId, sessionId, receiptKey, { status: "failed", result: { output, isError: true } });
          return { item: { ...base, output: null, error: output }, output, isError: true };
        }
        const output = refusalOutput(code, refusalMessage(code, { tool: name, speaker, server: tool.label }));
        await store.settleReceipt(accountId, sessionId, receiptKey, { status, result: { output, isError: true } });
        return { item: { ...base, output: null, error: output }, output, isError: true };
      }
    };

    /** A function tool call: refused here, or handed to the developer. */
    const disposeFunction = async (callId: string, name: string, rawArgs: string, parentId?: string): Promise<{ item: Item } | { refused: string; message: string }> => {
      const entry = catalog.functions.get(name);
      if (!entry) return { refused: "unknown_tool", message: `\`${name}\` is not a tool in this conversation. Do not call it again.` };
      const verdict = authorize(entry, acting, names);
      if (!verdict.allowed) {
        return { refused: verdict.code, message: refusalMessage(verdict.code, { tool: name, owners: verdict.owners, speaker }) };
      }
      let args = rawArgs;
      if (context.config.beforeToolCall) {
        const decision = await context.config.beforeToolCall(
          { accountId, name, kind: "function", arguments: args, onBehalfOf: acting, sessionId },
          context.env,
        );
        if (decision && "refuse" in decision) return { refused: decision.refuse.code, message: decision.refuse.message };
        if (decision && "arguments" in decision) args = decision.arguments;
      }
      return {
        item: {
          type: "function_call",
          id: mintId("fc"),
          call_id: callId,
          name,
          arguments: args,
          status: "completed",
          on_behalf_of: acting,
          ...(parentId ? { parent_id: parentId } : {}),
        },
      };
    };

    const dispose = async (call: LoopCall): Promise<CallResult> => {
      if (call.name === CODE_TOOL_NAME && codeAvailable && codeRunner) {
        return runCode(call);
      }
      const mcp = mcpTools.byName.get(call.name);
      if (mcp) {
        const result = await callMcp(call.callId, call.name, call.arguments, mcp);
        if ("refused" in result) return refuse(call, result.refused, result.message);
        return { visible: [result.item], output: result.output };
      }
      const result = await disposeFunction(call.callId, call.name, call.arguments);
      if ("refused" in result) return refuse(call, result.refused, result.message);
      handedOutIds.add(String(result.item.id));
      handedOut.push(result.item);
      return { visible: [result.item], pending: [result.item] };
    };

    /**
     * Code Mode: runs the program, making MCP calls now and collecting the
     * function calls it waits on, to hand out together (design, "A program
     * that calls function tools"). While it waits, the program is stored as an
     * open `rally:code_call` so the turn can run it again when the results
     * arrive.
     */
    const runProgram = async (code: string, callId: string): Promise<{ returned: Item; output: string } | { waiting: Item[] }> => {
      const gateway: ToolGateway = {
        call: async (name, args, childCallId) => {
          const mcp = mcpTools.byName.get(name);
          if (mcp) {
            const result = await callMcp(childCallId, name, args, mcp, callId);
            if ("refused" in result) return { output: refusalOutput(result.refused, result.message), isError: true };
            await append([{ type: "session.item.done", turn_id: turn.id, item: result.item }]);
            return { output: result.output, isError: result.isError };
          }
          const result = await disposeFunction(childCallId, name, args, callId);
          if ("refused" in result) return { output: refusalOutput(result.refused, result.message), isError: true };
          return { pending: true };
        },
      };
      const outcome = await codeRunner!.run({
        code,
        callId,
        turnId: turn.id,
        receipts: state.receipts,
        pendingCalls: state.pendingCalls,
        tools: [...catalog.functions.keys(), ...mcpTools.byName.keys()].map((name) => ({ name })),
        gateway,
        signal,
      });
      if (outcome.status === "returned") {
        return {
          returned: {
            type: "rally:code_call",
            id: mintId("code"),
            call_id: callId,
            status: "completed",
            code,
            output: outcome.output,
            is_error: outcome.isError,
            on_behalf_of: acting,
          },
          output: outcome.output,
        };
      }
      const waiting: Item[] = [];
      for (const call of outcome.calls) {
        const result = await disposeFunction(call.callId, call.name, call.arguments, callId);
        if ("refused" in result) continue;
        handedOutIds.add(String(result.item.id));
        handedOut.push(result.item);
        waiting.push(result.item);
      }
      return { waiting };
    };

    const runCode = async (call: LoopCall): Promise<CallResult> => {
      let code: string;
      try {
        code = String((JSON.parse(call.arguments) as { code?: unknown }).code ?? "");
      } catch {
        code = "";
      }
      const outcome = await runProgram(code, call.callId);
      if ("returned" in outcome) return { visible: [outcome.returned], output: outcome.output };
      const open: Item = { type: "rally:code_call", id: mintId("code"), call_id: call.callId, status: "in_progress", code, on_behalf_of: acting };
      return { visible: [open, ...outcome.waiting], pending: outcome.waiting };
    };

    // A turn resumed after its program's function results arrived runs the program again first.
    const open = codeRunner ? openProgram(state.items, turn.id) : null;
    let resumed: LoopResult | null = null;
    if (open) {
      const outcome = await runProgram(open.code, open.callId);
      if ("returned" in outcome) {
        await append([{ type: "session.item.done", turn_id: turn.id, item: outcome.returned }]);
        state.items.push({ ...outcome.returned, sequence: Number.MAX_SAFE_INTEGER });
      } else {
        resumed = { status: "requires_action", output: outcome.waiting, pending: outcome.waiting, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost: 0 } };
      }
    }
    const input = open ? renderInput().input : rendered.input;

    const result: LoopResult = resumed ?? await runLoop({
      upstream: context.upstream,
      body,
      input,
      signal,
      hooks: {
        dispose: async (calls) => {
          const results: CallResult[] = [];
          // Serial, so a program's receipts and this turn's appends keep one order.
          for (const call of calls) results.push(await dispose(call));
          return results;
        },
        onItemAdded: async (item) => {
          if (handedOutIds.has(String(item.id))) return;
          await sink.live("session.item.added", { turn_id: turn.id, item: item.type === "message" ? { ...item, content: [] } : item });
        },
        onTextDelta: async (itemId, _contentIndex, delta) => {
          await sink.live("session.turn.output_text.delta", { turn_id: turn.id, item_id: itemId, delta });
        },
        onItemDone: async (item) => {
          if (handedOutIds.has(String(item.id))) return;
          await append([{ type: "session.item.done", turn_id: turn.id, item }]);
        },
        afterModelCall: async (step) => {
          usage.cost += step.cost;
          usage.input_tokens += step.input_tokens;
          usage.output_tokens += step.output_tokens;
          unflushedCost += step.cost;
          const verdict = await recordUsage(context, {
            kind: "inference",
            model: step.model,
            cost: step.cost,
            inputTokens: step.input_tokens,
            outputTokens: step.output_tokens,
            participant: acting,
            sessionId,
            turnId: turn.id,
          });
          if (verdict === "stop") {
            stopReason = "insufficient_credits";
            return "stop";
          }
          const limit = state.session.budgetLimit;
          if (limit !== null && state.session.usageCost + usage.cost >= limit) {
            stopReason = "budget_reached";
            return "stop";
          }
          return "continue";
        },
        beforeStep: async () => {
          if (cancelRequested) return { stop: true };
          if (steer.length === 0) return {};
          const joined = steer.splice(0);
          const view = renderForModel({ items: joined, participants: roster, acting, instructions: undefined, multiParty: true });
          return { input: view.input };
        },
      },
    });
    clearInterval(timer);
    const turnUsage = { ...usage, participant: acting };
    const addCost = unflushedCost > 0 ? { cost: unflushedCost, participant: acting } : undefined;
    let release;
    if (result.status === "requires_action") {
      release = await store.releaseTurn(accountId, sessionId, lease, {
        status: "requires_action",
        usage,
        events: handedOut.map((item) => ({ type: "session.item.done", turn_id: turn.id, item })),
        waiting: {
          pendingCalls: handedOut.map((item) => ({
            callId: String(item.call_id),
            turnId: turn.id,
            name: String(item.name),
            arguments: String(item.arguments),
            onBehalfOf: acting,
            parentId: typeof item.parent_id === "string" ? item.parent_id : null,
          })),
        },
        ...(addCost ? { addCost } : {}),
      });
    } else {
      const ended = endOfTurn(result, stopReason);
      release = await store.releaseTurn(accountId, sessionId, lease, {
        status: ended.status,
        usage,
        events: [{ type: `session.turn.${ended.status}`, turn_id: turn.id, usage: turnUsage, ...ended.extra }],
        ...(stopReason === "budget_reached" ? { budgetReached: true } : {}),
        ...(addCost ? { addCost } : {}),
      });
    }
    if (!release.released) return null;
    await sink.stored(release.events);
    return release.next;
  } catch (error) {
    clearInterval(timer);
    if (lost || error instanceof LostLease || context.signal.aborted) {
      // Nothing more is written: the lease lapses and the next request reports the turn interrupted.
      return null;
    }
    const rally = error instanceof UpstreamError ? error.toRallyError() : error instanceof RallyError ? error : null;
    console.error(JSON.stringify({ event: "rally_turn_failed", code: rally?.code ?? (error instanceof Error ? error.name : "unknown") }));
    const release = await store.releaseTurn(accountId, sessionId, lease, {
      status: "failed",
      usage,
      events: [{
        type: "session.turn.failed",
        turn_id: turn.id,
        usage: { ...usage, participant: acting },
        error: { code: rally?.code ?? "turn_failed", message: rally?.message ?? "The turn failed." },
      }],
      ...(unflushedCost > 0 ? { addCost: { cost: unflushedCost, participant: acting } } : {}),
    });
    if (!release.released) return null;
    await sink.stored(release.events);
    return release.next;
  } finally {
    clearInterval(timer);
    context.signal.removeEventListener("abort", onCallerGone);
  }
}

/** The turn's program that is waiting on function results, if any. */
function openProgram(items: readonly Item[], turnId: string): { code: string; callId: string } | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.type !== "rally:code_call" || item.turn_id !== turnId) continue;
    if (item.status !== "in_progress") return null;
    return { code: String(item.code ?? ""), callId: String(item.call_id) };
  }
  return null;
}

function endOfTurn(result: LoopResult, stopReason: string | null): { status: "completed" | "failed" | "cancelled"; extra: Record<string, unknown> } {
  if (result.status === "stopped") return { status: "cancelled", extra: {} };
  if (result.status === "incomplete" && stopReason !== null) {
    return { status: "failed", extra: { error: { code: stopReason, message: stopReason === "budget_reached" ? "The session reached its budget." : "The account has no credit left." } } };
  }
  if (result.status === "incomplete") return { status: "completed", extra: { incomplete_details: { reason: result.incompleteReason ?? "incomplete" } } };
  return { status: "completed", extra: {} };
}

function codeToolDefinition(tools: Record<string, unknown>[]): Record<string, unknown> {
  const names = tools.map((tool) => String(tool.name)).join(", ");
  return {
    type: "function",
    name: CODE_TOOL_NAME,
    description: `Runs a JavaScript program with no network. Inside it, \`tools.<name>(args)\` calls one of this conversation's tools and returns a promise of its result (${names || "none"}). Calls in Promise.all run together. Return the value you want to read.`,
    parameters: {
      type: "object",
      properties: { code: { type: "string", description: "The body of an async function. Use `return` for the result." } },
      required: ["code"],
      additionalProperties: false,
    },
  };
}

interface ListInput {
  state: TurnState;
  catalog: ToolCatalog;
  agentTools: readonly AnyTool[];
  names: Map<string, string>;
  clientFor: (owner: string | null, label: string) => Promise<McpClient | null>;
  store: SessionStore;
  accountId: string;
  sessionId: string;
}

/**
 * Each MCP server's tools, from the lists cached on its entries. An entry
 * with no list yet is listed now and cached; a listing that fails leaves
 * that server out of this turn and is tried again at the next (design, "MCP
 * calls and tokens").
 */
async function listMcpTools(input: ListInput): Promise<{ definitions: Record<string, unknown>[]; byName: Map<string, McpTool> }> {
  const definitions: Record<string, unknown>[] = [];
  const byName = new Map<string, McpTool>();
  for (const [label, entry] of input.catalog.mcp) {
    const tools = new Map<string, McpToolDefinition>();
    for (const credential of input.state.credentials.filter((candidate) => candidate.serverLabel === label)) {
      let list = credential.toolList as McpToolDefinition[] | null;
      if (list === null) {
        try {
          const client = await input.clientFor(credential.participantId, label);
          list = client ? await client.listTools() : [];
          await input.store.putToolList(input.accountId, input.sessionId, credential.participantId, label, list);
        } catch (error) {
          if (error instanceof McpFailure) {
            console.warn(JSON.stringify({ event: "rally_mcp_list_failed", server_label: label, kind: error.kind }));
            continue;
          }
          throw error;
        }
      }
      const allowed = allowedTools(credential.participantId === null ? input.agentTools : ownerTools(input.state, credential.participantId), label);
      for (const tool of list) {
        if (allowed && !allowed.has(tool.name)) continue;
        tools.set(tool.name, tool);
      }
    }
    const note = entry.shared ? "" : `\n\nPersonal tool of ${ownerNames(entry.owners, input.names)}. Only a request from ${ownerNames(entry.owners, input.names)} may use it.`;
    for (const tool of tools.values()) {
      const name = mcpFunctionName(label, tool.name);
      byName.set(name, { label, tool: tool.name, entry });
      definitions.push({
        type: "function",
        name,
        description: `${tool.description ?? `${tool.name} on the ${label} server.`}${note}`,
        parameters: tool.inputSchema ?? { type: "object", properties: {} },
      });
    }
  }
  return { definitions, byName };
}

function ownerTools(state: TurnState, participantId: string): AnyTool[] {
  return (state.participants.find((participant) => participant.id === participantId)?.tools ?? []) as AnyTool[];
}

function allowedTools(tools: readonly AnyTool[], label: string): Set<string> | null {
  const definition = tools.find((tool) => tool.type === "mcp" && tool.server_label === label) as { allowed_tools?: unknown } | undefined;
  const allowed = definition?.allowed_tools;
  if (Array.isArray(allowed)) return new Set(allowed.map(String));
  if (allowed && typeof allowed === "object" && Array.isArray((allowed as { tool_names?: unknown }).tool_names)) {
    return new Set(((allowed as { tool_names: unknown[] }).tool_names).map(String));
  }
  return null;
}
