import * as z from "zod";

/**
 * The wire schemas of the Rally API.
 *
 * Rally checks only the fields it defines or refuses. Every object here is
 * loose: any field Rally does not name passes through to the upstream
 * unchanged, and the upstream decides whether it is valid
 * (docs/PRDs/2026-12-17_multi-person-agent-api/design.md, "Other request
 * fields").
 */

/**
 * A participant id. `.` and `..` are refused: URL normalization resolves them
 * before the request reaches Rally, so the participant could never be
 * addressed at `/v1/sessions/{id}/participants/{participant_id}`.
 */
export const ParticipantIdSchema = z.string().min(1).refine((id) => id !== "." && id !== "..", "must not be . or ..");

export const FunctionToolSchema = z.looseObject({
  type: z.literal("function"),
  name: z.string().min(1),
  description: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  strict: z.boolean().optional(),
});
export type FunctionTool = z.infer<typeof FunctionToolSchema>;

/**
 * An MCP server. `allowed_tools` filters its tools by name only. OpenAI's
 * filter also takes `read_only`, which Rally cannot honour (it reads no tool
 * annotations), so it is refused by name: ignoring it would expose every tool
 * on the server to a caller who asked for the read-only ones.
 */
export const McpToolSchema = z.looseObject({
  type: z.literal("mcp"),
  server_label: z.string().regex(/^[A-Za-z0-9_-]+$/u),
  server_url: z.url(),
  authorization: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  allowed_tools: z.union([
    z.array(z.string()),
    z.looseObject({ tool_names: z.array(z.string()).optional() }),
  ]).optional(),
  require_approval: z.unknown().optional(),
}).superRefine((tool, context) => {
  const filter = tool.allowed_tools;
  if (filter !== undefined && !Array.isArray(filter) && "read_only" in filter) {
    context.addIssue({
      code: "custom",
      path: ["allowed_tools", "read_only"],
      message: "is not supported. Rally filters an MCP server's tools by allowed_tools.tool_names only.",
    });
  }
});
export type McpTool = z.infer<typeof McpToolSchema>;

export const CodeToolSchema = z.looseObject({ type: z.literal("rally:code") });
export type CodeTool = z.infer<typeof CodeToolSchema>;

/** Any tool, checked by type at the point that accepts or refuses it. */
export const AnyToolSchema = z.looseObject({ type: z.string().min(1) });
export type AnyTool = z.infer<typeof AnyToolSchema>;

export const SessionToolSchema = z.discriminatedUnion("type", [
  FunctionToolSchema,
  McpToolSchema,
  CodeToolSchema,
]);
export type SessionTool = z.infer<typeof SessionToolSchema>;

export const ParticipantSchema = z.looseObject({
  id: ParticipantIdSchema,
  name: z.string().min(1),
  instructions: z.string().optional(),
  tools: z.array(AnyToolSchema).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type Participant = z.infer<typeof ParticipantSchema>;

export const AddressingModeSchema = z.enum(["auto", "always", "never"]);
export type AddressingMode = z.infer<typeof AddressingModeSchema>;

export const AddressingSchema = z.looseObject({
  mode: AddressingModeSchema.optional(),
  model: z.string().min(1).optional(),
  agent_name: z.string().min(1).optional(),
});
export type Addressing = z.infer<typeof AddressingSchema>;

export const AddressingDecisionSchema = z.enum(["agent", "both", "people", "unclear"]);
export type AddressingDecision = z.infer<typeof AddressingDecisionSchema>;

/**
 * Why a message got a `rally:no_reply` instead of a turn: it was said to the
 * people, the decision was unclear, the caller's `reply` or addressing mode
 * forced it, the session reached its budget, or the account had no credit.
 */
export const NoReplyReasonSchema = z.enum(["people", "unclear", "forced", "budget_reached", "insufficient_credits"]);
export type NoReplyReason = z.infer<typeof NoReplyReasonSchema>;

export const AddressingResultSchema = z.object({
  decision: AddressingDecisionSchema,
  source: z.enum(["model", "forced", "fallback"]),
  model: z.string().optional(),
});
export type AddressingResult = z.infer<typeof AddressingResultSchema>;

/** One Responses item. Its own fields are the upstream's; Rally reads the few it needs. */
export const ItemSchema = z.looseObject({ type: z.string().optional() });
export type Item = z.infer<typeof ItemSchema>;

export const ResponsesRequestSchema = z.looseObject({
  model: z.string().min(1),
  input: z.union([z.string(), z.array(ItemSchema)]).optional(),
  instructions: z.string().nullable().optional(),
  participants: z.array(ParticipantSchema).optional(),
  addressing: AddressingSchema.optional(),
  tools: z.array(AnyToolSchema).optional(),
  stream: z.boolean().optional(),
  store: z.boolean().optional(),
  previous_response_id: z.string().nullable().optional(),
});
export type ResponsesRequest = z.infer<typeof ResponsesRequestSchema>;

export const CompactRequestSchema = z.looseObject({
  model: z.string().min(1),
  input: z.union([z.string(), z.array(ItemSchema)]).optional(),
  instructions: z.string().nullable().optional(),
  participants: z.array(ParticipantSchema).optional(),
  prompt_cache_key: z.string().optional(),
  previous_response_id: z.string().nullable().optional(),
});
export type CompactRequest = z.infer<typeof CompactRequestSchema>;

export const UsageSchema = z.object({
  input_tokens: z.number(),
  input_tokens_details: z.object({ cached_tokens: z.number() }),
  output_tokens: z.number(),
  output_tokens_details: z.object({ reasoning_tokens: z.number() }),
  total_tokens: z.number(),
  cost: z.number(),
  cost_details: z.object({
    upstream_inference_cost: z.number(),
    addressing_cost: z.number(),
  }),
  participant: z.string().nullable().optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const AgentSchema = z.looseObject({
  model: z.string().min(1),
  instructions: z.string().optional(),
  tools: z.array(AnyToolSchema).optional(),
  addressing: AddressingSchema.optional(),
});
export type Agent = z.infer<typeof AgentSchema>;

export const BudgetSchema = z.object({ limit: z.number().nonnegative() });

export const CreateSessionSchema = z.looseObject({
  agent: AgentSchema,
  participants: z.array(ParticipantSchema).optional(),
  items: z.array(ItemSchema).optional(),
  budget: BudgetSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type CreateSession = z.infer<typeof CreateSessionSchema>;

export const UpdateSessionSchema = z.looseObject({
  agent: AgentSchema.optional(),
  budget: BudgetSchema.nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type UpdateSession = z.infer<typeof UpdateSessionSchema>;

export const PutParticipantSchema = z.looseObject({
  name: z.string().min(1),
  instructions: z.string().optional(),
  tools: z.array(AnyToolSchema).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type PutParticipant = z.infer<typeof PutParticipantSchema>;

const ClientEventBase = { id: z.string().min(1).optional() };

export const InputMessageEventSchema = z.looseObject({
  ...ClientEventBase,
  type: z.literal("session.input.message"),
  author: ParticipantIdSchema.optional(),
  content: z.union([z.string(), z.array(z.record(z.string(), z.unknown()))]),
  reply: AddressingModeSchema.optional(),
  delivery: z.enum(["queue", "steer"]).optional(),
});
export type InputMessageEvent = z.infer<typeof InputMessageEventSchema>;

export const ToolResultEventSchema = z.looseObject({
  ...ClientEventBase,
  type: z.literal("session.input.tool_result"),
  call_id: z.string().min(1),
  output: z.union([z.string(), z.array(z.record(z.string(), z.unknown()))]),
  is_error: z.boolean().optional(),
});
export type ToolResultEvent = z.infer<typeof ToolResultEventSchema>;

export const RespondEventSchema = z.looseObject({
  ...ClientEventBase,
  type: z.literal("session.input.respond"),
  message_id: z.string().min(1).optional(),
});
export type RespondEvent = z.infer<typeof RespondEventSchema>;

export const CancelEventSchema = z.looseObject({
  ...ClientEventBase,
  type: z.literal("session.input.cancel"),
  turn_id: z.string().min(1).optional(),
});
export type CancelEvent = z.infer<typeof CancelEventSchema>;

export const ClientEventSchema = z.discriminatedUnion("type", [
  InputMessageEventSchema,
  ToolResultEventSchema,
  RespondEventSchema,
  CancelEventSchema,
]);
export type ClientEvent = z.infer<typeof ClientEventSchema>;

export const PostEventsSchema = z.object({ events: z.array(ClientEventSchema).min(1) });
export type PostEvents = z.infer<typeof PostEventsSchema>;

export const SessionStatusSchema = z.enum(["idle", "in_progress", "requires_action", "budget_reached", "failed"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const TurnStatusSchema = z.enum([
  "queued",
  "in_progress",
  "requires_action",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type TurnStatus = z.infer<typeof TurnStatusSchema>;

/** Every refusal code the model can read, from the PRD's Agent behavior section. */
export const RefusalCodeSchema = z.enum([
  "tool_belongs_to_another_participant",
  "tool_needs_a_participant",
  "credential_rejected",
  "tool_result_not_received",
  "mcp_server_unreachable",
  "mcp_call_outcome_unknown",
  "tool_refused_by_policy",
  "turn_cancelled",
]);
export type RefusalCode = z.infer<typeof RefusalCodeSchema>;
