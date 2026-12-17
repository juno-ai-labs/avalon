import type { AnyTool, FunctionTool, McpTool } from "@rally/contracts";
import { FunctionToolSchema, McpToolSchema } from "@rally/contracts";
import { RallyError, fromZodError, invalidField } from "./errors";

export interface RosterParticipant {
  id: string;
  name: string;
  instructions?: string | undefined;
  tools: AnyTool[];
}

export interface FunctionEntry {
  definition: FunctionTool;
  shared: boolean;
  owners: Set<string>;
}

export interface McpEntry {
  label: string;
  serverUrl: string;
  shared: boolean;
  owners: Set<string>;
}

export interface ToolCatalog {
  functions: Map<string, FunctionEntry>;
  mcp: Map<string, McpEntry>;
  code: boolean;
}

export const CODE_TOOL_NAME = "code_execute";

/**
 * The room's tools: every tool on the agent and on each participant, with who
 * owns it. The model sees all of them on every turn (PRD key design decision 8).
 */
export function buildCatalog(
  agentTools: readonly AnyTool[],
  participants: readonly RosterParticipant[],
  options: { sessions: boolean },
): ToolCatalog {
  const catalog: ToolCatalog = { functions: new Map(), mcp: new Map(), code: false };
  const add = (tool: AnyTool, owner: string | null, param: string) => {
    if (tool.type === "function") {
      const parsed = FunctionToolSchema.safeParse(tool);
      if (!parsed.success) throw fromZodError(parsed.error, param);
      if (parsed.data.name === CODE_TOOL_NAME && options.sessions) {
        throw invalidField(`${param}.name`, `"${CODE_TOOL_NAME}" is reserved for Code Mode.`);
      }
      const existing = catalog.functions.get(parsed.data.name);
      if (existing) {
        if (canonicalJson(existing.definition) !== canonicalJson(parsed.data)) {
          throw new RallyError(
            400,
            "tool_definition_conflict",
            `${param}: the function "${parsed.data.name}" is defined differently elsewhere in this request.`,
            param,
          );
        }
        if (owner === null) existing.shared = true;
        else existing.owners.add(owner);
        return;
      }
      catalog.functions.set(parsed.data.name, {
        definition: parsed.data,
        shared: owner === null,
        owners: new Set(owner === null ? [] : [owner]),
      });
      return;
    }
    if (tool.type === "mcp") {
      if (!options.sessions) {
        throw new RallyError(400, "unsupported_tool_type", `${param}.type: only "function" is accepted here. Use a session for MCP tools.`, `${param}.type`);
      }
      const parsed = McpToolSchema.safeParse(tool);
      if (!parsed.success) throw fromZodError(parsed.error, param);
      checkApproval(parsed.data, param);
      const existing = catalog.mcp.get(parsed.data.server_label);
      if (existing) {
        if (existing.serverUrl !== parsed.data.server_url) {
          throw new RallyError(
            400,
            "tool_definition_conflict",
            `${param}.server_url: the server "${parsed.data.server_label}" has a different URL elsewhere in this request.`,
            `${param}.server_url`,
          );
        }
        if (owner === null) existing.shared = true;
        else existing.owners.add(owner);
        return;
      }
      catalog.mcp.set(parsed.data.server_label, {
        label: parsed.data.server_label,
        serverUrl: parsed.data.server_url,
        shared: owner === null,
        owners: new Set(owner === null ? [] : [owner]),
      });
      return;
    }
    if (tool.type === "rally:code") {
      if (!options.sessions) {
        throw new RallyError(400, "unsupported_tool_type", `${param}.type: only "function" is accepted here. Use a session for Code Mode.`, `${param}.type`);
      }
      if (owner !== null) {
        throw invalidField(`${param}.type`, "Code Mode is listed on the agent, not on a participant.");
      }
      catalog.code = true;
      return;
    }
    throw new RallyError(
      400,
      "unsupported_tool_type",
      options.sessions
        ? `${param}.type: a session accepts "function", "mcp" and "rally:code" tools.`
        : `${param}.type: only "function" is accepted here. Use a session for MCP tools.`,
      `${param}.type`,
    );
  };
  agentTools.forEach((tool, index) => add(tool, null, options.sessions ? `agent.tools[${index}]` : `tools[${index}]`));
  participants.forEach((participant, p) => {
    participant.tools.forEach((tool, index) => add(tool, participant.id, `participants[${p}].tools[${index}]`));
  });
  return catalog;
}

export function checkApproval(tool: McpTool, param: string): void {
  const value = tool.require_approval;
  if (value === undefined || value === "never") return;
  throw new RallyError(
    400,
    "approval_not_supported",
    `${param}.require_approval: Rally does not pause a call for approval. Omit the field or send "never"; use a function tool to gate a call yourself.`,
    `${param}.require_approval`,
  );
}

/** The function tools as the model receives them. A personal tool's description names its owners. */
export function upstreamFunctionTools(catalog: ToolCatalog, names: ReadonlyMap<string, string>): Record<string, unknown>[] {
  const tools: Record<string, unknown>[] = [];
  for (const entry of catalog.functions.values()) {
    if (entry.shared) {
      tools.push({ ...entry.definition });
      continue;
    }
    const owners = ownerNames(entry.owners, names);
    const note = `Personal tool of ${owners}. Only a request from ${owners} may use it.`;
    tools.push({
      ...entry.definition,
      description: entry.definition.description ? `${entry.definition.description}\n\n${note}` : note,
    });
  }
  return tools;
}

export type Authorization =
  | { allowed: true; credential: "participant" | "shared" }
  | { allowed: false; code: "tool_belongs_to_another_participant" | "tool_needs_a_participant"; owners: string };

/** Whether the acting participant may call a tool owned this way. */
export function authorize(
  entry: { shared: boolean; owners: Set<string> },
  acting: string | null,
  names: ReadonlyMap<string, string>,
): Authorization {
  if (acting !== null && entry.owners.has(acting)) return { allowed: true, credential: "participant" };
  if (entry.shared) return { allowed: true, credential: "shared" };
  return {
    allowed: false,
    code: acting === null ? "tool_needs_a_participant" : "tool_belongs_to_another_participant",
    owners: ownerNames(entry.owners, names),
  };
}

export function ownerNames(owners: Iterable<string>, names: ReadonlyMap<string, string>): string {
  const list = [...owners].map((id) => names.get(id) ?? id);
  if (list.length <= 1) return list[0] ?? "nobody";
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

export interface RefusalContext {
  tool: string;
  owners?: string;
  speaker: string | null;
  server?: string;
}

/**
 * The sentence the model reads for each refusal, from the PRD's refusal table.
 * In a turn no person started, a sentence that would tell the speaker something
 * says "say so in your reply" in its place.
 */
export function refusalMessage(code: string, context: RefusalContext): string {
  const speaker = context.speaker;
  const tell = (what: string) => (speaker === null ? "Say so in your reply." : `Tell ${speaker} ${what}.`);
  switch (code) {
    case "tool_belongs_to_another_participant":
      return `\`${context.tool}\` is a personal tool of ${context.owners}, and this turn acts for ${speaker ?? "no one"}. Do not call it again in this turn. ${tell(`that ${context.owners} can ask for this`)}`;
    case "tool_needs_a_participant":
      return `\`${context.tool}\` is a personal tool and no person started this turn. Do not call it again. Say that one of its owners, ${context.owners}, has to ask.`;
    case "credential_rejected":
      return speaker === null
        ? `The \`${context.server}\` server rejected this service's shared credential. Do not call it again in this turn. Say that \`${context.server}\` is unavailable and that whoever runs this service has to fix it; no one in the room can.`
        : `The \`${context.server}\` server rejected ${speaker}'s credential. Do not call it again in this turn. ${tell(`to reconnect \`${context.server}\``)}`;
    case "credential_rejected_shared":
      return `The \`${context.server}\` server rejected this service's shared credential. Do not call it again in this turn. Say that \`${context.server}\` is unavailable and that whoever runs this service has to fix it; no one in the room can.`;
    case "tool_result_not_received":
      return `No result arrived for \`${context.tool}\`. It may or may not have run. Do not call it again. Tell the room the outcome is unknown.`;
    case "mcp_server_unreachable":
      return `The \`${context.server}\` server could not be reached, so nothing ran. You may try once more; if it fails again, ${speaker === null ? "say so in your reply" : `tell ${speaker}`}.`;
    case "mcp_call_outcome_unknown":
      return `The \`${context.server}\` server did not answer after \`${context.tool}\` was sent. It may or may not have run. Do not call it again. ${tell("the outcome is unknown")}`;
    default:
      return `\`${context.tool}\` was refused (${code}). Do not call it again in this turn.`;
  }
}

/** The tool output a refusal becomes: a stable code and the sentence. */
export function refusalOutput(code: string, message: string): string {
  return JSON.stringify({ error: { code: code === "credential_rejected_shared" ? "credential_rejected" : code, message } });
}

export function canonicalJson(value: unknown): string {
  const sort = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sort);
    if (input && typeof input === "object") {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, nested]) => [key, sort(nested)]),
      );
    }
    return input;
  };
  return JSON.stringify(sort(value));
}
