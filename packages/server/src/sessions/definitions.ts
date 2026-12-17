import type { AnyTool, McpTool } from "@rally/contracts";
import type { RequestContext } from "../context";
import { RallyError } from "../errors";
import { microToDollars } from "../money";
import type { CredentialRecord, ParticipantRecord, SessionHead } from "../store/types";
import type { ToolCatalog } from "../tools";
import { buildCatalog } from "../tools";
import { sealSecret } from "./credentials";
import { isPrivateAddress } from "./mcp";

/** Tools as stored: MCP entries without `authorization` or `headers`, which go to credentials. */
export interface SplitTools {
  stored: Record<string, unknown>[];
  credentials: CredentialRecord[];
}

/**
 * Splits an owner's tools into what the session stores and shows, and the
 * encrypted credential entries. `param` names the list in errors. The list
 * has passed `checkRoom`, which parsed its MCP entries.
 */
export async function splitTools(
  tools: readonly AnyTool[],
  owner: string | null,
  param: string,
  context: RequestContext,
  sessionId: string,
): Promise<SplitTools> {
  const stored: Record<string, unknown>[] = [];
  const credentials: CredentialRecord[] = [];
  const labels = new Set<string>();
  for (const [index, tool] of tools.entries()) {
    if (tool.type !== "mcp") {
      stored.push({ ...tool });
      continue;
    }
    // Parsed by `checkRoom`, and the schema changes nothing it accepts.
    const parsed = tool as McpTool;
    const where = `${param}[${index}]`;
    if (labels.has(parsed.server_label)) {
      throw new RallyError(400, "tool_definition_conflict", `${where}.server_label: this server is listed twice for one owner.`, `${where}.server_label`);
    }
    labels.add(parsed.server_label);
    if (!context.config.allowPrivateMcpAddresses && isPrivateAddress(parsed.server_url)) {
      throw new RallyError(400, "mcp_server_not_public", `${where}.server_url: this server is not on a public address.`, `${where}.server_url`);
    }
    const { authorization, headers, ...shown } = parsed;
    stored.push(shown);
    credentials.push({
      participantId: owner,
      serverLabel: parsed.server_label,
      serverUrl: parsed.server_url,
      ciphertext: await sealSecret({ authorization, headers }, context.config.credentialKey?.(context.env), {
        accountId: context.caller.accountId,
        sessionId,
        owner,
        serverLabel: parsed.server_label,
        serverUrl: parsed.server_url,
      }),
      toolList: null,
    });
  }
  return { stored, credentials };
}

/** Checks a room's tools together, and that Code Mode can run where it is asked for. */
export function checkRoom(
  agentTools: readonly AnyTool[],
  participants: readonly { id: string; name: string; instructions?: string | null | undefined; tools: readonly Record<string, unknown>[] }[],
  context: RequestContext,
  options: { participantParam?: (index: number) => string; stored?: { agent: boolean; participant: (index: number) => boolean } } = {},
): ToolCatalog {
  const catalog = buildCatalog(
    agentTools,
    participants.map((participant) => ({
      id: participant.id,
      name: participant.name,
      instructions: participant.instructions ?? undefined,
      tools: participant.tools as AnyTool[],
    })),
    { sessions: true, ...options },
  );
  if (catalog.code && !context.config.codeLoader?.(context.env)) {
    throw new RallyError(
      400,
      "code_mode_unavailable",
      "agent.tools: this deployment has no Worker Loader binding, so rally:code cannot run here.",
      "agent.tools",
    );
  }
  return catalog;
}

export function participantView(participant: ParticipantRecord): Record<string, unknown> {
  return {
    id: participant.id,
    object: "session.participant",
    name: participant.name,
    ...(participant.instructions !== null ? { instructions: participant.instructions } : {}),
    tools: participant.tools,
    metadata: participant.metadata,
  };
}

/** The session object a read returns. Tokens are write-only and never appear. */
export function sessionView(loaded: SessionHead): Record<string, unknown> {
  const { session } = loaded;
  return {
    id: session.id,
    object: "session",
    status: session.status,
    agent: session.agent,
    participants: loaded.participants.map(participantView),
    // The store keeps micro-dollars; the wire is dollars.
    budget: session.budgetLimitMicro === null ? null : { limit: microToDollars(session.budgetLimitMicro), used: microToDollars(session.usageCostMicro) },
    usage: {
      cost: microToDollars(session.usageCostMicro),
      by_participant: Object.fromEntries(Object.entries(session.usageByParticipantMicro).map(([id, micro]) => [id, microToDollars(micro)])),
    },
    last_sequence: session.lastSequence,
    metadata: session.metadata,
    created_at: Math.floor(session.createdAt / 1000),
  };
}
