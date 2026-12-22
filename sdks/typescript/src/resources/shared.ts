/**
 * Types both API shapes share: content, items, tools, participants, addressing
 * and usage.
 *
 * Item and event unions list the types Rally sends today. A newer server can
 * send a type this library does not name yet; it arrives unchanged, so a
 * `switch` over `type` should keep a `default` branch.
 */

/** A JSON object Rally passes through without reading. */
export type JsonObject = Record<string, unknown>;

// Content

export interface InputText {
  type: "input_text";
  text: string;
}

export interface InputImage {
  type: "input_image";
  image_url?: string;
  file_id?: string;
  detail?: "low" | "high" | "auto";
}

export interface InputFile {
  type: "input_file";
  file_id?: string;
  file_data?: string;
  file_url?: string;
  filename?: string;
}

/** Content a person sends. Rally passes it to the model unchanged. */
export type InputContent = InputText | InputImage | InputFile;

export interface OutputText {
  type: "output_text";
  text: string;
  annotations: unknown[];
  logprobs?: unknown[];
}

export interface OutputRefusal {
  type: "refusal";
  refusal: string;
}

/** Content the agent writes. */
export type OutputContent = OutputText | OutputRefusal;

// Items

/**
 * A message in a transcript. A person's message carries `author`, the id of
 * the participant who wrote it; a message with no author is the developer's
 * own, attributed to no one.
 */
export interface InputMessage {
  type?: "message";
  role: "user" | "assistant" | "system" | "developer";
  content: string | (InputContent | OutputContent)[];
  author?: string;
  id?: string;
  status?: "in_progress" | "completed" | "incomplete";
}

/** A message the agent wrote. */
export interface OutputMessage {
  type: "message";
  id: string;
  role: "assistant";
  status: "in_progress" | "completed" | "incomplete";
  content: OutputContent[];
}

/**
 * A call the model made to a function tool. Rally hands it to the developer,
 * who runs it and sends back a `function_call_output` with the same `call_id`.
 * `on_behalf_of` is the participant the turn acts for; send it back unchanged
 * when continuing a multi-person transcript.
 */
export interface FunctionCall {
  type: "function_call";
  id?: string;
  call_id: string;
  name: string;
  /** The arguments as a JSON string, as the model wrote them. */
  arguments: string;
  status?: "in_progress" | "completed" | "incomplete";
  on_behalf_of?: string | null;
  /** The `rally:code_call` whose program made this call. */
  parent_id?: string;
}

/** The result of a function call, sent by the developer. */
export interface FunctionCallOutput {
  type: "function_call_output";
  id?: string;
  call_id: string;
  output: string | InputContent[];
  is_error?: boolean;
  parent_id?: string;
}

/** A call Rally made to an MCP server during a session turn, with the acting participant's credential. */
export interface McpCall {
  type: "mcp_call";
  id: string;
  call_id: string;
  server_label: string;
  name: string;
  arguments: string;
  on_behalf_of: string | null;
  /** Whose token the call carried: the acting participant's, or the agent's shared one. */
  credential: "participant" | "shared";
  output: string | null;
  error: string | null;
  parent_id?: string;
}

/**
 * Why the agent did not answer: the message was for the people, the decision
 * was unclear, the caller or the mode forced it, the session reached its
 * budget, or the account had no credit left.
 */
export type NoReplyReason = "people" | "unclear" | "forced" | "budget_reached" | "insufficient_credits";

/** The agent stayed quiet: the newest message was for the people in the conversation. */
export interface NoReply {
  type: "rally:no_reply";
  id: string;
  reason: NoReplyReason;
  /** In a session, the message this answers. */
  message_id?: string;
}

/** Every refusal code Rally sends today. */
export type RefusalCode =
  | "tool_belongs_to_another_participant"
  | "tool_needs_a_participant"
  | "credential_rejected"
  | "tool_result_not_received"
  | "mcp_server_unreachable"
  | "mcp_call_outcome_unknown"
  | "tool_refused_by_policy"
  | "turn_cancelled";

/**
 * A tool call Rally refused, most often a personal tool asked for by someone
 * other than its owner. `message` names the owner, so the person who may make
 * the call can be asked.
 */
export interface RefusedCall {
  type: "rally:refused_call";
  id: string;
  call_id: string;
  name: string;
  arguments: string;
  on_behalf_of: string | null;
  code: RefusalCode | (string & {});
  message: string;
}

/** A summary of earlier turns that stands in for them. Send it back as it came. */
export interface Compaction {
  type: "compaction";
  id: string;
  encrypted_content: string;
}

/** A Code Mode program the agent ran in a session. */
export interface CodeCall {
  type: "rally:code_call";
  id: string;
  call_id: string;
  status: "in_progress" | "completed";
  code: string;
  output?: string;
  is_error?: boolean;
  on_behalf_of: string | null;
}

/** An item Rally or the model put in a response's output or a session's transcript. */
export type OutputItem = OutputMessage | FunctionCall | McpCall | NoReply | RefusedCall | Compaction | CodeCall;

/** An item a request may carry in `input`: anything a transcript holds. */
export type InputItem = InputMessage | OutputItem | FunctionCallOutput;

// Tools

/** A tool the developer runs. */
export interface FunctionTool {
  type: "function";
  name: string;
  description?: string;
  /** A JSON Schema for the arguments. */
  parameters?: JsonObject;
  strict?: boolean;
}

/**
 * An MCP server Rally calls during a session turn. `authorization` and
 * `headers` are write-only: Rally encrypts them and never returns them.
 */
export interface McpTool {
  type: "mcp";
  server_label: string;
  server_url: string;
  /** The access token. Rally sends it as `Authorization: Bearer <token>`. */
  authorization?: string;
  headers?: Record<string, string>;
  allowed_tools?: string[] | { tool_names?: string[] };
}

/** Code Mode: lets the agent write a program that calls the conversation's tools. */
export interface CodeTool {
  type: "rally:code";
}

/** A tool on a session's agent or participant. */
export type SessionTool = FunctionTool | McpTool | CodeTool;

/** An MCP tool as a session returns it, without its credential. */
export type McpToolView = Omit<McpTool, "authorization" | "headers">;

/** A tool as a session returns it. */
export type SessionToolView = FunctionTool | McpToolView | CodeTool;

// People and addressing

/** A person in the conversation. Their tools are personal: the agent uses them only for their owner. */
export interface ParticipantParam<Tool = FunctionTool> {
  id: string;
  name: string;
  /** This person's own instructions; they apply to their requests only. */
  instructions?: string;
  tools?: Tool[];
  metadata?: JsonObject;
}

export type AddressingMode = "auto" | "always" | "never";

/** How Rally decides whether a message is for the agent. */
export interface AddressingParam {
  /** `auto` asks a small model; `always` and `never` decide without one. */
  mode?: AddressingMode;
  /** The model that decides in `auto` mode. */
  model?: string;
  /** The name people call the agent by. */
  agent_name?: string;
}

/** What the addressing step decided for the newest message. */
export interface AddressingResult {
  decision: "agent" | "both" | "people" | "unclear";
  source: "model" | "forced" | "fallback";
  model?: string;
}

// Usage

/** Token counts in the Open Responses shape, with Rally's cost beside them. */
export interface Usage {
  input_tokens: number;
  input_tokens_details: { cached_tokens: number };
  output_tokens: number;
  output_tokens_details: { reasoning_tokens: number };
  total_tokens: number;
  /** The whole cost: inference plus the addressing decision. */
  cost: number;
  cost_details: { upstream_inference_cost: number; addressing_cost: number };
  /** In a multi-person request, the participant the cost is charged to. */
  participant?: string | null;
}
