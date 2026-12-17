import type { AnyTool, Item } from "@rally/contracts";
import type { RequestContext } from "../context";
import { recordUsage } from "../context";
import { failureBody, logIfUnexpected } from "../errors";
import { mintId } from "../ids";
import type { CallResult, LoopCall, LoopResult } from "../loop";
import { runLoop } from "../loop";
import { costToMicro, microToDollars } from "../money";
import { emptyUsage } from "../upstream";
import { withoutForgedAttribution } from "../attribution";
import { renderForModel } from "../room";
import type {
  LoadedSession,
  Lease,
  NewEvent,
  PendingCallRecord,
  ReceiptRecord,
  RenewResult,
  SessionStore,
  StoredEvent,
  TurnRecord,
} from "../store/types";
import type { McpEntry, ToolCatalog } from "../tools";
import { CODE_TOOL_NAME, authorize, buildCatalog, ownerNames, personalToolNote, refusalMessage, refusalOutput, upstreamFunctionTools } from "../tools";
import { compactIfDue } from "./compaction";
import { openSecret, secretHeaders } from "./credentials";
import type { McpToolDefinition } from "./mcp";
import { McpClient, McpFailure, mcpFunctionName } from "./mcp";
import type { EventSink } from "./sink";

/** Renew the lease every 5 seconds (founder decision, PRD open question 2). */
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
    /** Rally's id for the program, unique in the session: every call it makes is named from it. */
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

  const controller = new AbortController();
  const onCallerGone = () => controller.abort();
  // A turn handed over after the caller left runs for nobody: it stops as one would when they leave.
  if (context.signal.aborted) controller.abort();
  context.signal.addEventListener("abort", onCallerGone);
  const signal = controller.signal;
  let lost = false;
  let cancelRequested = turn.cancelRequested;
  let after = state.lastSequence;
  /** Steers read and not yet given to the model, with their sequences. */
  const steer: (Item & { sequence: number })[] = [];
  /**
   * The sequence through which every steer read was given to the model. The
   * store queues a turn at release for any steer after it, so a steer stored
   * after the last read, or read by a renewal too late, still gets an answer.
   */
  const readThrough = () => (steer.length > 0 ? steer[0]!.sequence - 1 : after);
  const renewMs = context.config.turnLeaseRenewMs ?? DEFAULT_RENEW_MS;
  /** Takes in what a renewal saw. A renewal on the timer and the one at the end of the turn may see the same events; each is taken once. */
  const absorb = (renewal: RenewResult) => {
    if (!renewal.held) {
      lost = true;
      controller.abort();
      return;
    }
    if (renewal.cancelRequested) cancelRequested = true;
    for (const event of renewal.events) {
      if (event.sequence <= after) continue;
      after = event.sequence;
      const item = event.item as Item | undefined;
      if (event.type === "session.item.done" && item?.role === "user" && item.delivery === "steer" && (item.author ?? null) === acting) {
        steer.push({ ...item, sequence: event.sequence });
      }
    }
  };
  const timer = setInterval(() => {
    void store.renewTurn(accountId, sessionId, lease, after).then(absorb, () => undefined);
  }, renewMs);

  /** Every amount below is whole micro-dollars, added and compared as integers; `usage.cost` is its dollars for the wire. */
  let unflushedMicro = 0;
  /**
   * The turn's usage across every run of it: a turn resumed after its
   * function results arrived reports and stores what it spent before too.
   */
  let usageMicro = costToMicro(turn.usage.cost);
  const usage = { cost: turn.usage.cost, input_tokens: turn.usage.input_tokens, output_tokens: turn.usage.output_tokens };
  /**
   * The session's usage as last written, which already holds this turn's
   * earlier runs and every cost flushed since; the budget check adds only
   * what is not yet written. The limit is as last written too: an update
   * that raises, lowers or removes it mid-turn applies from the next append.
   */
  let sessionMicro = state.session.usageCostMicro;
  let limitMicro = state.session.budgetLimitMicro;
  let stopReason: "budget_reached" | "insufficient_credits" | null = null;
  /** The tokens of the turn's latest model call: what decides whether the session compacts. */
  let lastCall = null as { input_tokens: number; output_tokens: number } | null;
  const handedOut: Item[] = [];
  const handedOutIds = new Set<string>();
  /** Appends under the lease with the cost not yet written. `seen` false keeps the events from the caller: the server's own record, a compaction. */
  const append = async (events: NewEvent[], seen = true): Promise<StoredEvent[]> => {
    const result = await store.append(accountId, sessionId, {
      entries: [{ events }],
      lease,
      ...(unflushedMicro > 0 ? { addCost: { costMicro: unflushedMicro, participant: acting } } : {}),
    });
    if (!result.written) {
      lost = true;
      controller.abort();
      throw new LostLease();
    }
    unflushedMicro = 0;
    sessionMicro = result.usageTotalMicro;
    limitMicro = result.budgetLimitMicro;
    for (const event of result.events) {
      if (event.type === "session.item.done" && event.item) state.items.push({ ...(event.item as Item), sequence: event.sequence, turn_id: event.turn_id });
    }
    if (seen) await sink.stored(result.events);
    return result.events;
  };

  /**
   * The client for an owner's entry. A call reads the credential at call time,
   * so a token replaced mid-turn takes effect at the next call (design, "MCP
   * calls and tokens"); the client, and its MCP session, is kept only while
   * the stored ciphertext is the one it was made from.
   */
  const mcpClients = new Map<string, { ciphertext: string | null; serverUrl: string; client: McpClient }>();
  const clientFor = async (owner: string | null, label: string): Promise<McpClient | null> => {
    const credential = await store.getCredential(accountId, sessionId, owner, label);
    if (!credential) return null;
    const key = `${owner ?? ""}\u0000${label}`;
    const cached = mcpClients.get(key);
    if (cached && cached.ciphertext === credential.ciphertext && cached.serverUrl === credential.serverUrl) return cached.client;
    const secret = await openSecret(credential.ciphertext, context.config.credentialKey?.(context.env), {
      accountId,
      sessionId,
      owner,
      serverLabel: label,
      serverUrl: credential.serverUrl,
    });
    const client = new McpClient(credential.serverUrl, secretHeaders(secret), signal);
    mcpClients.set(key, { ciphertext: credential.ciphertext, serverUrl: credential.serverUrl, client });
    return client;
  };

  /**
   * A stop the store's own checks would leave unanswered: a spent credit holds
   * the queue. A caller who has gone holds it too: a turn handed to this
   * request would run for nobody and stop at once, so it stays queued for the
   * next request instead. A spent budget needs no flag: the store marks the
   * session from its usage and its limit as they are at the release, so a
   * budget raised after this turn's last append still frees it.
   */
  const stopFlags = () => ({
    ...(stopReason === "insufficient_credits" || context.signal.aborted ? { holdQueue: true } : {}),
  });
  /**
   * The cost of calls read to their end is owed whether or not the turn still
   * holds its lease, so a turn that lost it adds the cost to the session's
   * usage and budget without one, as an events request adds a decision's.
   */
  const oweCost = async () => {
    if (unflushedMicro <= 0) return;
    const costMicro = unflushedMicro;
    unflushedMicro = 0;
    await store.append(accountId, sessionId, { entries: [], addCost: { costMicro, participant: acting } }).catch(() => undefined);
  };

  try {
    const roster = state.participants.map((participant) => ({
      id: participant.id,
      name: participant.name,
      instructions: participant.instructions ?? undefined,
      tools: participant.tools as AnyTool[],
    }));
    const catalog = buildCatalog(agent.tools ?? [], roster, { sessions: true });
    // Settled before anything runs: a cancel recorded before the turn started,
    // or a session already at its budget (a waiting turn resumes whatever the budget).
    let early: LoopResult | null = null;
    if (cancelRequested) {
      early = { status: "stopped", output: [], pending: [], usage: emptyUsage() };
    } else if (limitMicro !== null && sessionMicro >= limitMicro) {
      stopReason = "budget_reached";
      early = { status: "incomplete", output: [], pending: [], usage: emptyUsage(), incompleteReason: "budget_reached" };
    }
    const mcpTools = early
      ? { definitions: [], byName: new Map<string, McpTool>() }
      : await listMcpTools({ state, catalog, agentTools: agent.tools ?? [], names, clientFor, store, accountId, sessionId });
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

    const refusedItem = (callId: string, name: string, args: string, code: string, message: string, parentId?: string): Item => ({
      type: "rally:refused_call",
      id: mintId("rc"),
      call_id: callId,
      name,
      arguments: args,
      on_behalf_of: acting,
      code,
      message,
      ...(parentId ? { parent_id: parentId } : {}),
    });
    const refuse = (call: LoopCall, code: string, message: string): CallResult => ({
      visible: [refusedItem(call.callId, call.name, call.arguments, code, message)],
      output: withoutForgedAttribution(refusalOutput(code, message)),
    });

    /** A direct or program call to an MCP tool: authorized, receipted, and made now. */
    const callMcp = async (callId: string, name: string, rawArgs: string, tool: McpTool, parentId?: string): Promise<{ item: Item; output: string; isError: boolean } | { refused: string; message: string }> => {
      const verdict = authorize(tool.entry, acting, names);
      if (!verdict.allowed) {
        return { refused: verdict.code, message: refusalMessage(verdict.code, { tool: name, owners: verdict.owners, speaker }) };
      }
      const excluded = excludedByEntry(state, agent.tools ?? [], verdict.credential === "participant" ? acting : null, tool, name, speaker, names);
      if (excluded) return excluded;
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
      // Keyed by an id Rally controls: an upstream may reuse a call id within
      // one turn. A program's call has one already (its position in the
      // program); a direct call uses its item's id.
      const receiptKey = { turnId: turn.id, key: parentId ? callId : String(base.id) };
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
        return { visible: [result.item], output: withoutForgedAttribution(result.output) };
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
    /**
     * `programId` is Rally's id for this program, the id of its open
     * `rally:code_call` while it waits, and the prefix of every call it makes:
     * the upstream's `callId` may be reused, even within one turn, so it
     * cannot tell one program's calls from another's.
     */
    const runProgram = async (code: string, callId: string, programId: string): Promise<{ returned: Item; output: string } | { waiting: Item[] }> => {
      // A program's calls already settled in the log, by an earlier run of it: a refusal, or an MCP call that never reached a receipt.
      // Only this program's: an upstream may reuse a call id, in another turn or this one.
      const settled = new Map<string, Item>();
      for (const item of state.items) {
        if (item.turn_id === turn.id && String(item.call_id).startsWith(`${programId}_`) && (item.type === "rally:refused_call" || item.type === "mcp_call")) {
          settled.set(String(item.call_id), item);
        }
      }
      // Each function call as the gateway decided it, with beforeToolCall's arguments, handed out as is.
      const decided = new Map<string, Item>();
      const refusedInProgram = async (childCallId: string, name: string, args: string, code: string, message: string) => {
        await append([{ type: "session.item.done", turn_id: turn.id, item: refusedItem(childCallId, name, args, code, message, callId) }]);
        return { output: refusalOutput(code, message), isError: true };
      };
      const gateway: ToolGateway = {
        call: async (name, args, childCallId) => {
          const earlier = settled.get(childCallId);
          if (earlier?.type === "rally:refused_call") {
            return { output: refusalOutput(String(earlier.code), String(earlier.message ?? "")), isError: true };
          }
          if (earlier?.type === "mcp_call") {
            const error = typeof earlier.error === "string" && earlier.error.length > 0 ? earlier.error : null;
            return { output: error ?? String(earlier.output ?? ""), isError: error !== null };
          }
          const mcp = mcpTools.byName.get(name);
          if (mcp) {
            const result = await callMcp(childCallId, name, args, mcp, callId);
            if ("refused" in result) return refusedInProgram(childCallId, name, args, result.refused, result.message);
            await append([{ type: "session.item.done", turn_id: turn.id, item: result.item }]);
            return { output: result.output, isError: result.isError };
          }
          const result = await disposeFunction(childCallId, name, args, callId);
          if ("refused" in result) return refusedInProgram(childCallId, name, args, result.refused, result.message);
          decided.set(childCallId, result.item);
          return { pending: true };
        },
      };
      const outcome = await codeRunner!.run({
        code,
        callId: programId,
        turnId: turn.id,
        receipts: state.receipts,
        pendingCalls: state.pendingCalls,
        tools: [...catalog.functions.keys(), ...mcpTools.byName.keys()].map((name) => ({ name })),
        gateway,
        signal,
      });
      const waiting: Item[] = [];
      if (outcome.status === "waiting") {
        for (const call of outcome.calls) {
          const item = decided.get(call.callId);
          if (item) waiting.push(item);
        }
      }
      if (outcome.status === "returned" || waiting.length === 0) {
        // A run that hands nothing out has ended: settle `code_execute` rather than leave it open with nothing to wait on.
        // A guard no input reaches today (the runner waits only on calls the gateway decided); without it the
        // turn would wait with no calls and hold the session for good.
        const output = outcome.status === "returned"
          ? outcome.output
          : refusalOutput("program_failed", "The program stopped without returning a value. Do not run it again unchanged.");
        return {
          returned: {
            type: "rally:code_call",
            id: mintId("code"),
            call_id: callId,
            status: "completed",
            code,
            output,
            is_error: outcome.status === "returned" ? outcome.isError : true,
            on_behalf_of: acting,
          },
          output,
        };
      }
      for (const item of waiting) {
        handedOutIds.add(String(item.id));
        handedOut.push(item);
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
      const programId = mintId("code");
      const outcome = await runProgram(code, call.callId, programId);
      if ("returned" in outcome) return { visible: [outcome.returned], output: withoutForgedAttribution(outcome.output) };
      const open: Item = { type: "rally:code_call", id: programId, call_id: call.callId, status: "in_progress", code, on_behalf_of: acting };
      return { visible: [open, ...outcome.waiting], pending: outcome.waiting };
    };

    // A turn resumed after its program's function results arrived runs the program again first.
    const open = codeRunner && !early ? openProgram(state.items, turn.id) : null;
    let resumed: LoopResult | null = null;
    if (open) {
      const outcome = await runProgram(open.code, open.callId, open.id);
      if ("returned" in outcome) {
        await append([{ type: "session.item.done", turn_id: turn.id, item: outcome.returned }]);
      } else {
        resumed = { status: "requires_action", output: outcome.waiting, pending: outcome.waiting, usage: emptyUsage() };
      }
    }
    const input = open ? renderInput().input : rendered.input;

    const loopFrom = (from: Record<string, unknown>[]) => runLoop({
      upstream: context.upstream,
      body,
      input: from,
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
          lastCall = { input_tokens: step.input_tokens, output_tokens: step.output_tokens };
          const stepMicro = costToMicro(step.cost);
          usageMicro += stepMicro;
          usage.cost = microToDollars(usageMicro);
          usage.input_tokens += step.input_tokens;
          usage.output_tokens += step.output_tokens;
          unflushedMicro += stepMicro;
          const verdict = await recordUsage(context, {
            kind: "inference",
            model: step.model,
            cost: step.cost,
            costMissing: step.cost_missing,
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
          if (limitMicro !== null && sessionMicro + unflushedMicro >= limitMicro) {
            stopReason = "budget_reached";
            return "stop";
          }
          return "continue";
        },
        beforeStep: async () => {
          if (cancelRequested) return { stop: true };
          if (steer.length === 0) return {};
          const joined = steer.splice(0);
          state.items.push(...joined);
          const view = renderForModel({ items: joined.map(({ sequence: _sequence, ...item }) => item), participants: roster, acting, instructions: undefined, multiParty: true });
          return { input: view.input };
        },
      },
    });
    let result: LoopResult = early ?? resumed ?? await loopFrom(input);
    // `beforeStep` runs only before another step, so a steer or a cancel that
    // arrived during the turn's last step is read here, once, before the turn
    // is settled. A steer is a next step for its author's own message (PRD,
    // "Sending a message"); a cancel ends the turn as cancelled.
    while (result.status !== "stopped" && stopReason === null) {
      absorb(await store.renewTurn(accountId, sessionId, lease, after));
      if (lost) throw new LostLease();
      if (cancelRequested) {
        result = { ...result, status: "stopped" };
        break;
      }
      if (result.status !== "completed" || steer.length === 0) break;
      state.items.push(...steer.splice(0));
      result = await loopFrom(renderInput().input);
    }
    // Only a turn that answered compacts: not one that failed, was cancelled,
    // waits on the developer, or stopped at the budget or out of credit. It
    // runs after the answer and before the release, so the turn's lease
    // keeps renewing and fences the write; a steer read meanwhile is queued
    // at the release as any late steer is.
    if (result.status === "completed" && stopReason === null && lastCall && (limitMicro === null || sessionMicro + unflushedMicro < limitMicro)) {
      await compactIfDue({
        context,
        store,
        sessionId,
        turnId: turn.id,
        model: agent.model,
        instructions: agent.instructions,
        lastCall,
        // A model call like any other: metered once, owed by the session and
        // its acting participant, and a refusal holds the queue.
        meter: async (step, model) => {
          unflushedMicro += costToMicro(step.cost);
          const verdict = await recordUsage(context, {
            kind: "compaction",
            model,
            cost: step.cost,
            costMissing: step.cost_missing,
            inputTokens: step.input_tokens,
            outputTokens: step.output_tokens,
            participant: acting,
            sessionId,
            turnId: turn.id,
          });
          if (verdict === "stop") stopReason = "insufficient_credits";
        },
        write: async (event) => {
          await append([event], false);
        },
      });
    }
    clearInterval(timer);
    const turnUsage = { ...usage, participant: acting };
    const addCost = unflushedMicro > 0 ? { costMicro: unflushedMicro, participant: acting } : undefined;
    let release;
    if (result.status === "requires_action") {
      release = await store.releaseTurn(accountId, sessionId, lease, {
        status: "requires_action",
        readThrough: readThrough(),
        usage,
        events: handedOut.map((item) => ({ type: "session.item.done", turn_id: turn.id, item })),
        waiting: {
          pendingCalls: handedOut.map((item) => ({
            id: String(item.id),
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
        readThrough: readThrough(),
        usage,
        events: [{ type: `session.turn.${ended.status}`, turn_id: turn.id, usage: turnUsage, ...ended.extra }],
        ...stopFlags(),
        ...(addCost ? { addCost } : {}),
      });
    }
    if (!release.released) {
      await oweCost();
      return null;
    }
    unflushedMicro = 0;
    await sink.stored(release.events);
    return release.next;
  } catch (error) {
    clearInterval(timer);
    if (lost || error instanceof LostLease || context.signal.aborted) {
      // A failure Rally did not expect still reaches the log, though nobody is answered.
      if (!lost && !(error instanceof LostLease)) logIfUnexpected(error, signal.reason);
      // No events are written: the lease lapses and the next request reports
      // the turn interrupted. The cost is owed all the same.
      await oweCost();
      return null;
    }
    // An unexpected error is logged with its name and place, and the turn reports `internal_error`.
    const failure = failureBody(error, "The turn failed.");
    console.error(JSON.stringify({ event: "rally_turn_failed", code: failure.code }));
    const release = await store.releaseTurn(accountId, sessionId, lease, {
      status: "failed",
      readThrough: readThrough(),
      usage,
      events: [{ type: "session.turn.failed", turn_id: turn.id, usage: { ...usage, participant: acting }, error: failure }],
      // A failed call can still be the one that spent the last credit or the budget.
      ...stopFlags(),
      ...(unflushedMicro > 0 ? { addCost: { costMicro: unflushedMicro, participant: acting } } : {}),
    });
    if (!release.released) {
      await oweCost();
      return null;
    }
    await sink.stored(release.events);
    return release.next;
  } finally {
    clearInterval(timer);
    context.signal.removeEventListener("abort", onCallerGone);
  }
}

/** The turn's program that is waiting on function results, if any. */
function openProgram(items: readonly Item[], turnId: string): { code: string; callId: string; id: string } | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.type !== "rally:code_call" || item.turn_id !== turnId) continue;
    if (item.status !== "in_progress") return null;
    return { code: String(item.code ?? ""), callId: String(item.call_id), id: String(item.id) };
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
    const note = entry.shared ? "" : `\n\n${personalToolNote(entry.owners, input.names)}`;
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

/**
 * A refusal when the entry whose credential this call would use leaves the
 * tool out of its `allowed_tools`. Each owner's `allowed_tools` is their own
 * (design, "Tool"), and the model's catalogue is the union across owners, so
 * a tool one owner allows can be called in a turn whose credential does not:
 * the acting participant's own entry, or the agent's shared entry they fall
 * back to. The refusal names the participants whose own entry allows it, so
 * the model can say who may ask.
 */
function excludedByEntry(
  state: TurnState,
  agentTools: readonly AnyTool[],
  credentialOwner: string | null,
  tool: McpTool,
  name: string,
  speaker: string | null,
  names: ReadonlyMap<string, string>,
): { refused: string; message: string } | null {
  const allowed = allowedTools(credentialOwner === null ? agentTools : ownerTools(state, credentialOwner), tool.label);
  if (!allowed || allowed.has(tool.tool)) return null;
  const acting = state.turn.onBehalfOf;
  const owners = state.participants
    .filter((participant) => participant.id !== acting && hasEntry(participant.tools as AnyTool[], tool.label))
    .filter((participant) => allowedTools(participant.tools as AnyTool[], tool.label)?.has(tool.tool) ?? true)
    .map((participant) => participant.id);
  if (owners.length > 0) {
    const code = acting === null ? "tool_needs_a_participant" : "tool_belongs_to_another_participant";
    return { refused: code, message: refusalMessage(code, { tool: name, owners: ownerNames(owners, names), speaker }) };
  }
  const tell = speaker === null ? "Say so in your reply." : `Tell ${speaker} it is not available to them.`;
  return {
    refused: "tool_refused_by_policy",
    message: `\`${name}\` is not one of the tools this turn's \`${tool.label}\` connection allows. Do not call it again in this turn. ${tell}`,
  };
}

function hasEntry(tools: readonly AnyTool[], label: string): boolean {
  return tools.some((tool) => tool.type === "mcp" && tool.server_label === label);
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
