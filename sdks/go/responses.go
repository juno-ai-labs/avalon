package rally

import (
	"context"
	"encoding/json"
	"net/http"
)

// ResponseService is the stateless shape: POST /v1/responses and POST
// /v1/responses/compact. The caller holds the transcript and sends it each
// time; Rally stores nothing.
type ResponseService struct {
	config *config
}

// Input is a request's input: one text message, or a list of items. Build
// it with [InputText] or [InputItems].
type Input struct {
	text  string
	items []InputItem
	set   bool
	list  bool
}

// InputText is input that is one message from the user.
func InputText(text string) Input { return Input{text: text, set: true} }

// InputItems is input that is a transcript: messages, function call
// outputs, and the items earlier responses returned.
func InputItems(items ...InputItem) Input {
	if items == nil {
		items = []InputItem{}
	}
	return Input{items: items, set: true, list: true}
}

// IsZero reports whether the input was never set, so it is not sent.
func (in Input) IsZero() bool { return !in.set }

// MarshalJSON writes a string or an array.
func (in Input) MarshalJSON() ([]byte, error) {
	if in.list {
		return json.Marshal(in.items)
	}
	return json.Marshal(in.text)
}

// ResponseNewParams is the body of POST /v1/responses: what OpenAI's
// Responses API takes, plus Rally's participants and addressing. Only
// function tools are accepted here; the caller runs them.
type ResponseNewParams struct {
	// Model is the model to run, such as "openai/gpt-5-mini".
	Model string `json:"model"`
	// Input is the transcript, or one user message.
	Input Input `json:"input,omitzero"`
	// Instructions are the agent's instructions.
	Instructions string `json:"instructions,omitzero"`
	// Participants is the roster of a conversation among people. With it,
	// messages name their Author, and personal tools are usable only for
	// their owner.
	Participants []Participant `json:"participants,omitzero"`
	// Addressing decides whether the newest messages are for the agent.
	Addressing *Addressing `json:"addressing,omitzero"`
	// Tools are the agent's shared function tools.
	Tools []Tool `json:"tools,omitzero"`

	// Temperature, TopP, MaxOutputTokens and Reasoning go to the model
	// unchanged.
	Temperature     *float64   `json:"temperature,omitzero"`
	TopP            *float64   `json:"top_p,omitzero"`
	MaxOutputTokens *int64     `json:"max_output_tokens,omitzero"`
	Reasoning       *Reasoning `json:"reasoning,omitzero"`

	// Extra holds fields to send that this type does not name, such as
	// tool_choice; Rally passes them to the model.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the params with their Extra fields, every MCP token
// and header as "[redacted]". A call sends the values.
func (p ResponseNewParams) MarshalJSON() ([]byte, error) { return p.marshalJSON(false) }

func (p ResponseNewParams) marshalJSON(reveal bool) ([]byte, error) {
	type wire ResponseNewParams
	return marshalFields(wire(p), p.Extra, reveal,
		secretField{"participants", p.Participants, p.Participants != nil},
		secretField{"tools", p.Tools, p.Tools != nil})
}

// streaming is the params with "stream": true.
type streaming struct {
	params any
}

func (s streaming) MarshalJSON() ([]byte, error) { return s.marshalJSON(false) }

func (s streaming) marshalJSON(reveal bool) ([]byte, error) {
	data, err := encode(s.params, reveal)
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	fields["stream"] = json.RawMessage("true")
	return json.Marshal(fields)
}

// Response is a complete response object.
type Response struct {
	ID        string `json:"id"`
	Object    string `json:"object"`
	CreatedAt int64  `json:"created_at"`
	// CompletedAt is 0 until the response completes.
	CompletedAt int64  `json:"completed_at"`
	Model       string `json:"model"`
	// Status is "completed", "incomplete", "failed" or "in_progress".
	Status string `json:"status"`
	// Output is what the agent produced: messages, function calls to run,
	// and Rally's rally:no_reply and rally:refused_call items.
	Output            []OutputItem       `json:"output"`
	Error             *ErrorDetail       `json:"error"`
	IncompleteDetails *IncompleteDetails `json:"incomplete_details"`
	Instructions      string             `json:"instructions"`
	// Addressing is how Rally decided the newest message was, or was not,
	// for the agent.
	Addressing *AddressingResult `json:"addressing"`
	Usage      *Usage            `json:"usage"`

	// Raw is the response as Rally sent it, with every setting it echoes
	// (temperature, tool_choice and the rest).
	Raw json.RawMessage `json:"-"`
}

// OutputText joins the text of every output_text part of every message in
// Output.
func (r *Response) OutputText() string { return outputText(r.Output) }

// UnmarshalJSON reads the response and keeps its JSON in Raw.
func (r *Response) UnmarshalJSON(data []byte) error {
	type plain Response
	if err := json.Unmarshal(data, (*plain)(r)); err != nil {
		return err
	}
	r.Raw = rawCopy(data)
	return nil
}

// ErrorDetail is a failed response's or turn's error.
type ErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// IncompleteDetails says why a response or turn stopped short.
type IncompleteDetails struct {
	Reason string `json:"reason"`
}

// Usage is what a response used, with Rally's cost beside the tokens.
type Usage struct {
	InputTokens        int64 `json:"input_tokens"`
	InputTokensDetails struct {
		CachedTokens int64 `json:"cached_tokens"`
	} `json:"input_tokens_details"`
	OutputTokens        int64 `json:"output_tokens"`
	OutputTokensDetails struct {
		ReasoningTokens int64 `json:"reasoning_tokens"`
	} `json:"output_tokens_details"`
	TotalTokens int64 `json:"total_tokens"`
	// Cost is the whole cost, inference and addressing, in the unit the
	// deployment bills in.
	Cost        float64 `json:"cost"`
	CostDetails struct {
		UpstreamInferenceCost float64 `json:"upstream_inference_cost"`
		AddressingCost        float64 `json:"addressing_cost"`
	} `json:"cost_details"`
	// Participant is who the response acted for, in a conversation with
	// participants; nil when it acted for no one.
	Participant *string `json:"participant"`
}

// Response stream event types.
const (
	EventResponseCreated            = "response.created"
	EventResponseInProgress         = "response.in_progress"
	EventAddressingDecided          = "rally:addressing.decided"
	EventOutputItemAdded            = "response.output_item.added"
	EventContentPartAdded           = "response.content_part.added"
	EventOutputTextDelta            = "response.output_text.delta"
	EventOutputTextDone             = "response.output_text.done"
	EventContentPartDone            = "response.content_part.done"
	EventFunctionCallArgumentsDelta = "response.function_call_arguments.delta"
	EventFunctionCallArgumentsDone  = "response.function_call_arguments.done"
	EventOutputItemDone             = "response.output_item.done"
	EventResponseCompleted          = "response.completed"
	EventResponseIncomplete         = "response.incomplete"
)

// ResponseStreamEvent is one event of a streamed response. Which fields are
// set depends on Type:
//
//   - response.created, response.in_progress, response.completed,
//     response.incomplete: Response.
//   - rally:addressing.decided: Addressing.
//   - response.output_item.added and .done: OutputIndex, Item.
//   - response.content_part.added and .done: ItemID, OutputIndex,
//     ContentIndex, Part.
//   - response.output_text.delta: ItemID, OutputIndex, ContentIndex, Delta.
//   - response.output_text.done: ItemID, OutputIndex, ContentIndex, Text.
//   - response.function_call_arguments.delta: ItemID, OutputIndex, Delta.
//   - response.function_call_arguments.done: ItemID, OutputIndex, Arguments.
//
// A failed response ends the stream with an [*Error] instead of an event.
type ResponseStreamEvent struct {
	Type           string            `json:"type"`
	SequenceNumber int64             `json:"sequence_number"`
	Response       *Response         `json:"response"`
	Addressing     *AddressingResult `json:"addressing"`
	OutputIndex    int               `json:"output_index"`
	ContentIndex   int               `json:"content_index"`
	ItemID         string            `json:"item_id"`
	Item           *OutputItem       `json:"item"`
	Part           *ContentPart      `json:"part"`
	Delta          string            `json:"delta"`
	Text           string            `json:"text"`
	Arguments      string            `json:"arguments"`

	// Raw is the event as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

var responseStreamEnd = map[string]bool{EventResponseCompleted: true, EventResponseIncomplete: true}

func decodeResponseEvent(data []byte, eventType string) (ResponseStreamEvent, error) {
	type plain ResponseStreamEvent
	var event plain
	if err := json.Unmarshal(data, &event); err != nil {
		return ResponseStreamEvent{}, err
	}
	event.Type = eventType
	event.Raw = rawCopy(data)
	return ResponseStreamEvent(event), nil
}

// New creates a response and waits for the whole of it.
func (s *ResponseService) New(ctx context.Context, params ResponseNewParams, opts ...Option) (*Response, error) {
	var out Response
	err := s.config.with(opts).doJSON(ctx, request{method: http.MethodPost, path: "/v1/responses", body: params}, &out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// NewStreaming creates a response and streams it as server-sent events. A
// request Rally refuses returns its error here, before any event is read.
func (s *ResponseService) NewStreaming(ctx context.Context, params ResponseNewParams, opts ...Option) (*Stream[ResponseStreamEvent], error) {
	res, err := s.config.with(opts).send(ctx, request{method: http.MethodPost, path: "/v1/responses", body: streaming{params}}, true)
	if err != nil {
		return nil, err
	}
	return newStream(ctx, res, responseStreamEnd, decodeResponseEvent), nil
}

// CompactParams is the body of POST /v1/responses/compact.
type CompactParams struct {
	// Model is the model that writes the summary.
	Model string `json:"model"`
	// Input is the transcript to compact.
	Input Input `json:"input,omitzero"`
	// Instructions are the agent's instructions, so the summary keeps what
	// they make relevant.
	Instructions string `json:"instructions,omitzero"`
	// Participants is the roster the transcript's authors are from.
	Participants   []Participant `json:"participants,omitzero"`
	PromptCacheKey string        `json:"prompt_cache_key,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the params with their Extra fields, every MCP token
// and header as "[redacted]". A call sends the values.
func (p CompactParams) MarshalJSON() ([]byte, error) { return p.marshalJSON(false) }

func (p CompactParams) marshalJSON(reveal bool) ([]byte, error) {
	type wire CompactParams
	return marshalFields(wire(p), p.Extra, reveal, secretField{"participants", p.Participants, p.Participants != nil})
}

// CompactedResponse is a compacted transcript: one compaction item that
// summarizes the earlier items, then the items kept as they were. Send its
// Output as the next request's input, followed by new messages.
type CompactedResponse struct {
	ID        string       `json:"id"`
	Object    string       `json:"object"`
	CreatedAt int64        `json:"created_at"`
	Output    []OutputItem `json:"output"`
	Usage     *Usage       `json:"usage"`
	// Raw is the answer as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON reads the answer and keeps its JSON in Raw.
func (r *CompactedResponse) UnmarshalJSON(data []byte) error {
	type plain CompactedResponse
	if err := json.Unmarshal(data, (*plain)(r)); err != nil {
		return err
	}
	r.Raw = rawCopy(data)
	return nil
}

// Compact summarizes a transcript into one compaction item, keeping the
// newest messages and any function call still waiting for its output.
func (s *ResponseService) Compact(ctx context.Context, params CompactParams, opts ...Option) (*CompactedResponse, error) {
	var out CompactedResponse
	err := s.config.with(opts).doJSON(ctx, request{method: http.MethodPost, path: "/v1/responses/compact", body: params}, &out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}
