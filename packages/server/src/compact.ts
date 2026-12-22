import type { Item } from "@rally/contracts";
import { CompactRequestSchema } from "@rally/contracts";
import { contentText } from "./attribution";
import { decodeCompaction, encodeCompaction } from "./compaction-codec";
import type { RequestContext } from "./context";
import { readJson, recordUsageLater } from "./context";
import { RallyError, UpstreamError, fromZodError, invalidField, jsonResponse } from "./errors";
import { mintId } from "./ids";
import { checkAuthors, isOutputItem, isUserMessage, normalizeInput } from "./room";
import { responseUsage } from "./responses";
import type { Upstream, UpstreamUsage } from "./upstream";
import { readModelCall } from "./upstream";

const SUMMARY_INSTRUCTIONS = `You summarize a conversation between several people and one AI agent, so the agent can continue it from your summary alone.

Write plain prose and short lists. Keep:
- each request and each decision, under the name and id of the person who made it;
- which exchanges were between people and not said to the agent;
- each tool call, the person it acted for, and its outcome;
- anything still owed to someone: open questions, promised work, unanswered requests.

Do not invent anything. Do not add advice. Refer to people by name and id, for example "Maya (p_maya)".`;

/**
 * The tail a compaction keeps unchanged: user messages after the last output
 * item, and any function call still waiting for its output. Everything before
 * it is summarized.
 */
export function splitForCompaction(items: readonly Item[]): { head: Item[]; tail: Item[] } {
  const answered = new Set(items.filter((item) => item.type === "function_call_output").map((item) => String(item.call_id)));
  const openCalls = new Set(
    items.filter((item) => item.type === "function_call" && !answered.has(String(item.call_id))).map((item) => item),
  );
  let cut = items.length;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (isUserMessage(item) || openCalls.has(item)) {
      cut = index;
      continue;
    }
    if (isOutputItem(item)) break;
    cut = index;
  }
  return { head: items.slice(0, cut), tail: items.slice(cut) };
}

/** The transcript as text for the summary writer: one line per item, with authors. */
export function transcriptText(items: readonly Item[], names: ReadonlyMap<string, string>): string {
  const lines: string[] = [];
  const said = new Set<number>();
  let run: number[] = [];
  items.forEach((item, index) => {
    if (isUserMessage(item)) run.push(index);
    else {
      if (item.type === "rally:no_reply") for (const message of run) said.add(message);
      run = [];
    }
  });
  items.forEach((item, index) => {
    if (item.type === "compaction") {
      lines.push(`[Earlier summary]\n${decodeCompaction(item, `input[${index}]`).summary}`);
      return;
    }
    if (isUserMessage(item)) {
      const author = typeof item.author === "string" ? `${names.get(item.author) ?? item.author} (${item.author})` : "System";
      lines.push(`${author}${said.has(index) ? " [to the people, not the agent]" : ""}: ${contentText(item.content)}`);
      return;
    }
    if ((item.type === "message" || item.type === undefined) && item.role === "assistant") {
      lines.push(`Agent: ${contentText(item.content)}`);
      return;
    }
    if (item.type === "function_call") {
      lines.push(`Agent called ${String(item.name)}(${String(item.arguments ?? "")}) for ${actor(item.on_behalf_of, names)} [call ${String(item.call_id)}]`);
      return;
    }
    if (item.type === "function_call_output") {
      lines.push(`Result of call ${String(item.call_id)}: ${String(typeof item.output === "string" ? item.output : JSON.stringify(item.output))}`);
      return;
    }
    if (item.type === "rally:refused_call") {
      lines.push(`Agent tried ${String(item.name)} for ${actor(item.on_behalf_of, names)}; refused (${String(item.code)}).`);
      return;
    }
    if (item.type === "mcp_call") {
      lines.push(`Agent called ${String(item.server_label)}.${String(item.name)} for ${actor(item.on_behalf_of, names)}: ${String(item.error ?? item.output ?? "")}`);
      return;
    }
    if (item.type === "rally:code_call") {
      lines.push(`Agent ran a program for ${actor(item.on_behalf_of, names)}; it returned: ${String(item.output ?? "")}`);
    }
  });
  return lines.join("\n");
}

function actor(value: unknown, names: ReadonlyMap<string, string>): string {
  return typeof value === "string" ? `${names.get(value) ?? value} (${value})` : "no one";
}

/**
 * One call to the named model that writes the summary. `meter` sees the call
 * once the upstream reports what it cost, even when it failed. Only a summary
 * the model finished is returned: a failed, cut-off or blank call throws, so
 * no partial or empty summary becomes the record of the conversation.
 */
export async function writeSummary(input: {
  upstream: Upstream;
  model: string;
  agentInstructions: string | null | undefined;
  transcript: string;
  promptCacheKey?: string | undefined;
  meter(usage: UpstreamUsage, model: string): Promise<unknown>;
}): Promise<{ summary: string; model: string; usage: UpstreamUsage }> {
  const instructions = input.agentInstructions
    ? `${SUMMARY_INSTRUCTIONS}\n\nThe agent works under these instructions; keep what they make relevant:\n${input.agentInstructions}`
    : SUMMARY_INSTRUCTIONS;
  let summary = "";
  const call = await readModelCall(
    input.upstream.responses({
      model: input.model,
      instructions,
      input: [{ type: "message", role: "user", content: `Summarize this conversation:\n\n${input.transcript}` }],
      ...(input.promptCacheKey ? { prompt_cache_key: input.promptCacheKey } : {}),
    }),
    {
      model: input.model,
      onEvent: async (event) => {
        if (event.type === "response.output_text.delta" && typeof event.delta === "string") summary += event.delta;
      },
    },
  );
  if (call.response) await input.meter(call.usage, call.model);
  if (call.error) throw call.error;
  if (call.status === "incomplete") {
    throw new UpstreamError(502, "summary_incomplete", "The upstream stopped before the summary was finished.");
  }
  // A blank summary would replace the head of the transcript with nothing.
  if (summary.trim() === "") throw new UpstreamError(502, "summary_empty", "The upstream finished with an empty summary.");
  return { summary: summary.trim(), model: call.model, usage: call.usage };
}

export async function handleCompact(request: Request, context: RequestContext): Promise<Response> {
  const parsed = CompactRequestSchema.safeParse(await readJson(request));
  if (!parsed.success) throw fromZodError(parsed.error);
  const body = parsed.data;
  if (body.previous_response_id !== undefined && body.previous_response_id !== null) {
    throw new RallyError(400, "stateless_only", "previous_response_id: send the transcript to compact in input.", "previous_response_id");
  }
  const participants = body.participants ?? [];
  const ids = new Set<string>();
  participants.forEach((participant, index) => {
    if (ids.has(participant.id)) throw invalidField(`participants[${index}].id`, "appears twice in the roster.");
    ids.add(participant.id);
  });
  const items = normalizeInput(body.input);
  checkAuthors(items, ids);
  const names = new Map(participants.map((participant) => [participant.id, participant.name]));
  const { head, tail } = splitForCompaction(items);
  const responseId = mintId("cmp_resp");
  const written = await writeSummary({
    upstream: context.upstream,
    model: body.model,
    agentInstructions: body.instructions,
    transcript: transcriptText(head, names),
    promptCacheKey: body.prompt_cache_key,
    // Nothing reads the usage port's verdict here: the summary is the whole
    // answer, so its debit runs after the response, under `waitUntil`.
    meter: async (usage, model) =>
      recordUsageLater(context, {
        kind: "compaction",
        model,
        cost: usage.cost,
        costMissing: usage.cost_missing,
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        participant: null,
        responseId,
      }),
  });
  return jsonResponse({
    id: responseId,
    object: "response.compaction",
    created_at: Math.floor(Date.now() / 1000),
    output: [{ type: "compaction", id: mintId("cmp"), encrypted_content: encodeCompaction(written.summary) }, ...tail],
    usage: responseUsage(written.usage, 0),
  });
}
