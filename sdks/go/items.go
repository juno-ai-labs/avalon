package rally

import (
	"bytes"
	"encoding/json"
)

// Content is a message's content, or a tool's output: plain text, or a list
// of parts. It is sent as a JSON string when Parts is nil and as an array
// otherwise, and decoded the same way.
type Content struct {
	// Text is the content when it is a plain string.
	Text string
	// Parts is the content when it is a list, such as input_text,
	// input_image or output_text parts.
	Parts []ContentPart
}

// Text returns content that is a plain string.
func Text(s string) Content { return Content{Text: s} }

// Parts returns content that is a list of parts.
func Parts(parts ...ContentPart) Content {
	if parts == nil {
		parts = []ContentPart{}
	}
	return Content{Parts: parts}
}

// MarshalJSON writes the parts when there are any, else the text.
func (c Content) MarshalJSON() ([]byte, error) {
	if c.Parts != nil {
		return json.Marshal(c.Parts)
	}
	return json.Marshal(c.Text)
}

// UnmarshalJSON reads a string, an array of parts, or null.
func (c *Content) UnmarshalJSON(data []byte) error {
	*c = Content{}
	switch trimmed := bytes.TrimSpace(data); {
	case bytes.Equal(trimmed, []byte("null")):
		return nil
	case len(trimmed) > 0 && trimmed[0] == '[':
		return json.Unmarshal(trimmed, &c.Parts)
	default:
		return json.Unmarshal(trimmed, &c.Text)
	}
}

// ContentPart is one part of a message's content.
type ContentPart struct {
	// Type is the part's type, such as "input_text" or "output_text".
	Type string `json:"type"`
	// Text is the part's text, for a text part.
	Text string `json:"text,omitzero"`
	// Extra holds the part's other fields: sent as written, and on a part
	// read from Rally, the fields this package does not name (annotations,
	// image_url) as json.RawMessage values.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the part with its Extra fields.
func (p ContentPart) MarshalJSON() ([]byte, error) {
	type wire ContentPart
	return marshalWithExtra(wire(p), p.Extra)
}

// UnmarshalJSON reads the part, keeping the fields it does not name in Extra.
func (p *ContentPart) UnmarshalJSON(data []byte) error {
	type wire ContentPart
	var w wire
	extra, err := unmarshalWithExtra(data, &w)
	if err != nil {
		return err
	}
	*p = ContentPart(w)
	p.Extra = extra
	return nil
}

// InputItem is one item of a request's input or a session's seed items:
// an [InputMessage], a [FunctionCallOutput], or an [OutputItem] that Rally
// returned earlier and the caller sends back as part of the transcript.
type InputItem interface {
	isInputItem()
}

// InputMessage is a message in a transcript.
type InputMessage struct {
	// Role is "user" for a person or the developer, "assistant" for the
	// agent, or "system" or "developer" for instructions.
	Role string `json:"role,omitzero"`
	// Author is the id of the participant who wrote the message. Leave it
	// empty for a message from the developer.
	Author string `json:"author,omitzero"`
	// Content is the message's text or parts. It is always sent.
	Content Content `json:"content"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

func (InputMessage) isInputItem() {}

// MarshalJSON writes the message as a "message" item.
func (m InputMessage) MarshalJSON() ([]byte, error) {
	type plain InputMessage
	return marshalWithExtra(struct {
		Type string `json:"type"`
		plain
	}{"message", plain(m)}, m.Extra)
}

// FunctionCallOutput answers a function call Rally handed back.
type FunctionCallOutput struct {
	// CallID is the call_id of the function_call this answers.
	CallID string `json:"call_id"`
	// Output is the result the model reads. It is always sent.
	Output Content `json:"output"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

func (FunctionCallOutput) isInputItem() {}

// MarshalJSON writes the output as a "function_call_output" item.
func (o FunctionCallOutput) MarshalJSON() ([]byte, error) {
	type plain FunctionCallOutput
	return marshalWithExtra(struct {
		Type string `json:"type"`
		plain
	}{"function_call_output", plain(o)}, o.Extra)
}

// Item types, the values of [OutputItem.Type].
const (
	ItemMessage            = "message"
	ItemFunctionCall       = "function_call"
	ItemFunctionCallOutput = "function_call_output"
	ItemMCPCall            = "mcp_call"
	ItemNoReply            = "rally:no_reply"
	ItemRefusedCall        = "rally:refused_call"
	ItemCodeCall           = "rally:code_call"
	ItemCompaction         = "compaction"
)

// OutputItem is one item Rally returned: in a response's output, a
// compaction's output, or a session event. Which fields are set depends on
// Type:
//
//   - "message": Role, Status, Content, and Author on a person's message.
//   - "function_call": CallID, Name, Arguments, Status, and OnBehalfOf in a
//     conversation with participants.
//   - "function_call_output": CallID, Output, IsError.
//   - "mcp_call": CallID, ServerLabel, Name, Arguments, OnBehalfOf,
//     Credential, and Output or Error.
//   - "rally:no_reply": Reason, and MessageID in a session.
//   - "rally:refused_call": CallID, Name, Arguments, OnBehalfOf, Code,
//     Message.
//   - "rally:code_call": CallID, Status, OnBehalfOf, Code (the program),
//     and Output and IsError once it has returned.
//   - "compaction": EncryptedContent.
//
// An item is sent as its set fields, then the fields of Extra that none of
// them sends. An item read from Rally keeps in Extra every field its typed
// fields would not send back: the fields this package does not name, and
// those Rally sent empty or null, such as the on_behalf_of: null of a call
// made for no one in a conversation with participants. So the item can be
// appended to the next request's input as it is, and a field changed on it
// is sent as changed. To build such a call yourself, set
// Extra: map[string]any{"on_behalf_of": nil}.
type OutputItem struct {
	Type   string `json:"type"`
	ID     string `json:"id,omitzero"`
	Status string `json:"status,omitzero"`

	Role    string  `json:"role,omitzero"`
	Author  string  `json:"author,omitzero"`
	Content Content `json:"content,omitzero"`

	CallID    string `json:"call_id,omitzero"`
	Name      string `json:"name,omitzero"`
	Arguments string `json:"arguments,omitzero"`
	// OnBehalfOf is the participant the call acted for; nil when it acted
	// for no one or the conversation has no participants. Rally's null for
	// a call made for no one among participants is kept in Extra.
	OnBehalfOf *string `json:"on_behalf_of,omitzero"`
	ParentID   string  `json:"parent_id,omitzero"`

	Output  Content `json:"output,omitzero"`
	Error   string  `json:"error,omitzero"`
	IsError bool    `json:"is_error,omitzero"`

	ServerLabel string `json:"server_label,omitzero"`
	// Credential is whose token an MCP call used: "participant" for the
	// acting participant's own, or "shared" for the server's shared one.
	Credential string `json:"credential,omitzero"`

	// Code is a refused call's reason, such as
	// "tool_belongs_to_another_participant", or a rally:code_call's program.
	Code    string `json:"code,omitzero"`
	Message string `json:"message,omitzero"`

	// Reason is why there was no reply: "people", "unclear", "forced",
	// "budget_reached" or "insufficient_credits".
	Reason    string `json:"reason,omitzero"`
	MessageID string `json:"message_id,omitzero"`

	EncryptedContent string `json:"encrypted_content,omitzero"`
	// Imported is set on an item a session was created with.
	Imported bool `json:"imported,omitzero"`

	// Extra holds fields to send that no set field sends, and on an item
	// read from Rally, the fields its typed fields would not send back, as
	// json.RawMessage values. A set field wins over Extra.
	Extra map[string]any `json:"-"`

	// Raw is the item as Rally sent it, with every field. It is for
	// reading only: an item is sent from its fields and Extra.
	Raw json.RawMessage `json:"-"`
}

func (OutputItem) isInputItem() {}

// IsZero reports whether c holds neither text nor parts, so an absent
// content is not sent.
func (c Content) IsZero() bool { return c.Text == "" && c.Parts == nil }

// MarshalJSON writes the item's set fields, then each Extra field that none
// of them wrote.
func (o OutputItem) MarshalJSON() ([]byte, error) {
	type wire OutputItem
	data, err := json.Marshal(wire(o))
	if err != nil || len(o.Extra) == 0 {
		return data, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	for name, value := range o.Extra {
		if _, set := fields[name]; set {
			continue
		}
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		fields[name] = raw
	}
	return json.Marshal(fields)
}

// UnmarshalJSON reads the item, keeping in Extra each field its typed
// fields would not write back, and its JSON in Raw.
func (o *OutputItem) UnmarshalJSON(data []byte) error {
	type wire OutputItem
	var w wire
	if err := json.Unmarshal(data, &w); err != nil {
		return err
	}
	var received, kept map[string]json.RawMessage
	if err := json.Unmarshal(data, &received); err != nil {
		return err
	}
	typed, err := json.Marshal(w)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(typed, &kept); err != nil {
		return err
	}
	*o = OutputItem(w)
	for name, value := range received {
		if _, ok := kept[name]; ok {
			continue
		}
		if o.Extra == nil {
			o.Extra = map[string]any{}
		}
		o.Extra[name] = value
	}
	o.Raw = rawCopy(data)
	return nil
}

// outputText joins the text of the output_text parts of every message.
func outputText(items []OutputItem) string {
	var b bytes.Buffer
	for _, item := range items {
		if item.Type != "message" {
			continue
		}
		for _, part := range item.Content.Parts {
			if part.Type == "output_text" {
				b.WriteString(part.Text)
			}
		}
	}
	return b.String()
}
