import type { RequestOptions, Stream, Transport } from "../core.js";
import { requestJSON, requestStream } from "../core.js";
import type {
  AddressingParam,
  AddressingResult,
  FunctionTool,
  InputItem,
  JsonObject,
  OutputContent,
  OutputItem,
  OutputText,
  ParticipantParam,
  Usage,
} from "./shared.js";

// Requests

/**
 * A stateless request: the developer holds the transcript and sends it each
 * time. Fields Rally does not read (`temperature`, `reasoning` and the rest)
 * go to the model unchanged, so any extra field is accepted here.
 */
export interface ResponseCreateParamsBase {
  model: string;
  /** A string, or the transcript as items. Each person's message carries `author`. */
  input?: string | InputItem[];
  instructions?: string | null;
  /** The people in the conversation. With two or more, Rally decides whether each message is for the agent. */
  participants?: ParticipantParam[];
  addressing?: AddressingParam;
  /** The agent's shared tools. Only function tools: the developer runs them. */
  tools?: FunctionTool[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; name: string };
  parallel_tool_calls?: boolean;
  temperature?: number;
  top_p?: number;
  max_output_tokens?: number;
  max_tool_calls?: number;
  reasoning?: { effort?: string; summary?: string } & JsonObject;
  text?: JsonObject;
  metadata?: Record<string, string>;
  prompt_cache_key?: string;
  safety_identifier?: string;
  [field: string]: unknown;
}

export interface ResponseCreateParamsNonStreaming extends ResponseCreateParamsBase {
  stream?: false;
}

export interface ResponseCreateParamsStreaming extends ResponseCreateParamsBase {
  /** Answer with server-sent events instead of one response object. */
  stream: true;
}

export type ResponseCreateParams = ResponseCreateParamsNonStreaming | ResponseCreateParamsStreaming;

/** A transcript to summarize. The summary replaces everything before the newest exchange. */
export interface ResponseCompactParams {
  /** The model that writes the summary. */
  model: string;
  input?: string | InputItem[];
  /** The agent's instructions, so the summary keeps what they make relevant. */
  instructions?: string | null;
  participants?: ParticipantParam[];
  prompt_cache_key?: string;
  [field: string]: unknown;
}

// Responses

/** A complete Open Responses response object, with Rally's additions. */
export interface Response {
  id: string;
  object: "response";
  created_at: number;
  completed_at: number | null;
  model: string;
  status: "in_progress" | "completed" | "incomplete" | "failed";
  error: { code: string; message: string } | null;
  incomplete_details: { reason: string } | null;
  output: OutputItem[];
  /** Whether the newest message was for the agent, and who decided. */
  addressing?: AddressingResult;
  usage: Usage | null;
  /**
   * The text of every `output_text` part in the output's messages, joined.
   * Added by this library; it is not on the wire.
   */
  output_text: string;
  instructions: string | null;
  /** The tools the model was shown; a personal tool's description carries its ownership note. */
  tools: (FunctionTool & { description: string | null; parameters: JsonObject | null; strict: boolean | null })[];
  tool_choice: unknown;
  truncation: string;
  parallel_tool_calls: boolean;
  text: JsonObject;
  top_p: number;
  presence_penalty: number;
  frequency_penalty: number;
  top_logprobs: number;
  temperature: number;
  reasoning: JsonObject | null;
  max_output_tokens: number | null;
  max_tool_calls: number | null;
  previous_response_id: null;
  store: false;
  background: false;
  service_tier: string;
  metadata: JsonObject;
  safety_identifier: string | null;
  prompt_cache_key: string | null;
}

/** A compacted transcript: one `compaction` item, then the items kept as they were. */
export interface CompactedResponse {
  id: string;
  object: "response.compaction";
  created_at: number;
  output: InputItem[];
  usage: Usage;
}

// Stream events

interface StreamEventBase {
  sequence_number: number;
}

export interface ResponseLifecycleEvent extends StreamEventBase {
  type: "response.created" | "response.in_progress" | "response.completed" | "response.incomplete";
  response: Response;
}

/** Follows `response.created` when Rally decided whether the newest message was for the agent. */
export interface AddressingDecidedEvent extends StreamEventBase {
  type: "rally:addressing.decided";
  addressing: AddressingResult;
}

export interface OutputItemEvent extends StreamEventBase {
  type: "response.output_item.added" | "response.output_item.done";
  output_index: number;
  item: OutputItem;
}

export interface ContentPartEvent extends StreamEventBase {
  type: "response.content_part.added" | "response.content_part.done";
  item_id: string;
  output_index: number;
  content_index: number;
  part: OutputContent;
}

export interface OutputTextDeltaEvent extends StreamEventBase {
  type: "response.output_text.delta";
  item_id: string;
  output_index: number;
  content_index: number;
  delta: string;
  logprobs: unknown[];
}

export interface OutputTextDoneEvent extends StreamEventBase {
  type: "response.output_text.done";
  item_id: string;
  output_index: number;
  content_index: number;
  text: string;
  logprobs: unknown[];
}

export interface FunctionCallArgumentsDeltaEvent extends StreamEventBase {
  type: "response.function_call_arguments.delta";
  item_id: string;
  output_index: number;
  delta: string;
}

export interface FunctionCallArgumentsDoneEvent extends StreamEventBase {
  type: "response.function_call_arguments.done";
  item_id: string;
  output_index: number;
  arguments: string;
}

/**
 * An event of a streamed response. A `response.failed` event is not yielded:
 * it raises a RallyError carrying its code.
 */
export type ResponseStreamEvent =
  | ResponseLifecycleEvent
  | AddressingDecidedEvent
  | OutputItemEvent
  | ContentPartEvent
  | OutputTextDeltaEvent
  | OutputTextDoneEvent
  | FunctionCallArgumentsDeltaEvent
  | FunctionCallArgumentsDoneEvent;

const TERMINAL = new Set(["response.completed", "response.incomplete"]);

/** Joins the text of every `output_text` part in a response's messages. */
export function outputText(output: readonly OutputItem[]): string {
  return output
    .flatMap((item) => (item.type === "message" && Array.isArray(item.content) ? item.content : []))
    .filter((part): part is OutputText => part.type === "output_text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
}

type WireResponse = Omit<Response, "output_text">;

function withOutputText(response: WireResponse): Response {
  return Object.assign(response, { output_text: outputText(Array.isArray(response.output) ? response.output : []) });
}

/** `/v1/responses`: the stateless shape. */
export class Responses {
  /** @internal */
  constructor(private readonly transport: Transport) {}

  /**
   * Creates a response. With `stream: true`, resolves to a stream of events
   * once Rally accepts the request.
   */
  create(body: ResponseCreateParamsNonStreaming, options?: RequestOptions): Promise<Response>;
  create(body: ResponseCreateParamsStreaming, options?: RequestOptions): Promise<Stream<ResponseStreamEvent>>;
  create(body: ResponseCreateParams, options?: RequestOptions): Promise<Response | Stream<ResponseStreamEvent>>;
  async create(body: ResponseCreateParams, options?: RequestOptions): Promise<Response | Stream<ResponseStreamEvent>> {
    const call = { method: "POST", path: "/v1/responses", body, options } as const;
    if (body.stream === true) {
      return requestStream<ResponseStreamEvent>(this.transport, call, {
        terminal: TERMINAL,
        map: (event) => {
          if ("response" in event) withOutputText(event.response);
          return event;
        },
      });
    }
    return withOutputText(await requestJSON<WireResponse>(this.transport, call));
  }

  /** Summarizes a transcript into one `compaction` item that stands in for it. */
  compact(body: ResponseCompactParams, options?: RequestOptions): Promise<CompactedResponse> {
    return requestJSON<CompactedResponse>(this.transport, { method: "POST", path: "/v1/responses/compact", body, options });
  }
}
