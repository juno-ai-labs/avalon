package rally

import (
	"bytes"
	"encoding/json"
)

// Tool is a tool the agent may call: a function tool the caller runs, an MCP
// server Rally calls inside a session, or Rally's Code Mode. Which fields
// apply depends on Type; [FunctionTool], [MCPTool] and [CodeTool] build each.
//
// A tool is owned by the agent (shared, usable for anyone) or by the
// participant whose Tools list holds it (personal, usable only for them).
type Tool struct {
	// Type is "function", "mcp" or "rally:code".
	Type string `json:"type"`

	// Name, Description, Parameters and Strict describe a function tool.
	Name        string         `json:"name,omitzero"`
	Description string         `json:"description,omitzero"`
	Parameters  map[string]any `json:"parameters,omitzero"`
	Strict      *bool          `json:"strict,omitzero"`

	// ServerLabel names an MCP server; letters, digits, "_" and "-".
	ServerLabel string `json:"server_label,omitzero"`
	// ServerURL is the MCP server's Streamable HTTP endpoint.
	ServerURL string `json:"server_url,omitzero"`
	// Authorization is the token Rally sends to the MCP server as
	// "Authorization: Bearer <token>". Rally stores it encrypted and never
	// returns it.
	Authorization Secret `json:"authorization,omitzero"`
	// Headers are other headers Rally sends to the MCP server, stored and
	// hidden like Authorization.
	Headers map[string]Secret `json:"headers,omitzero"`
	// AllowedTools limits which of the server's tools the agent sees.
	AllowedTools []string `json:"allowed_tools,omitzero"`

	// Extra holds fields to send that this type does not name, and on a
	// tool read from Rally, the fields it does not name as json.RawMessage
	// values.
	Extra map[string]any `json:"-"`
}

// FunctionTool returns a function tool. parameters is its JSON Schema, or
// nil for none.
func FunctionTool(name, description string, parameters map[string]any) Tool {
	return Tool{Type: "function", Name: name, Description: description, Parameters: parameters}
}

// MCPTool returns an MCP server that Rally calls with token as its bearer
// token. An empty token sends none.
func MCPTool(serverLabel, serverURL string, token Secret) Tool {
	return Tool{Type: "mcp", ServerLabel: serverLabel, ServerURL: serverURL, Authorization: token}
}

// CodeTool returns Rally's Code Mode tool, which lets the model run a
// program that calls the other tools. It needs a deployment with a Worker
// Loader.
func CodeTool() Tool { return Tool{Type: "rally:code"} }

// MarshalJSON writes the tool with its Extra fields, its Authorization and
// Headers as "[redacted]".
func (t Tool) MarshalJSON() ([]byte, error) { return t.marshalJSON(false) }

func (t Tool) marshalJSON(reveal bool) ([]byte, error) {
	type wire Tool
	return marshalFields(wire(t), t.Extra, reveal,
		secretField{"authorization", t.Authorization, t.Authorization != ""},
		secretField{"headers", t.Headers, t.Headers != nil})
}

// UnmarshalJSON reads the tool, keeping the fields it does not name in
// Extra. allowed_tools in its object form, {"tool_names": [...]}, is read
// into AllowedTools.
func (t *Tool) UnmarshalJSON(data []byte) error {
	type plain Tool
	var w struct {
		plain
		AllowedTools json.RawMessage `json:"allowed_tools,omitzero"`
	}
	extra, err := unmarshalWithExtra(data, &w)
	if err != nil {
		return err
	}
	*t = Tool(w.plain)
	t.Extra = extra
	switch allowed := bytes.TrimSpace(w.AllowedTools); {
	case len(allowed) == 0 || bytes.Equal(allowed, []byte("null")):
	case allowed[0] == '[':
		if err := json.Unmarshal(allowed, &t.AllowedTools); err != nil {
			return err
		}
	default:
		var object struct {
			ToolNames []string `json:"tool_names"`
		}
		if err := json.Unmarshal(allowed, &object); err != nil {
			return err
		}
		t.AllowedTools = object.ToolNames
	}
	return nil
}

// Participant is a person in a conversation. In a request it joins the
// roster; read from a session it is how the session stores them, with MCP
// tokens removed.
type Participant struct {
	// ID is the participant's id, which messages name as their Author.
	ID string `json:"id,omitzero"`
	// Name is how the agent refers to them.
	Name string `json:"name,omitzero"`
	// Instructions tell the agent about this person.
	Instructions string `json:"instructions,omitzero"`
	// Tools are this person's own tools, usable only in turns that act
	// for them. In a session an MCP tool's token here is theirs.
	Tools []Tool `json:"tools,omitzero"`
	// Metadata is the caller's own data about the participant.
	Metadata map[string]any `json:"metadata,omitzero"`
	// Extra holds fields to send that this type does not name, and on a
	// participant read from Rally, the fields it does not name (such as
	// "object") as json.RawMessage values.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the participant with its Extra fields, its tools'
// secrets as "[redacted]".
func (p Participant) MarshalJSON() ([]byte, error) { return p.marshalJSON(false) }

func (p Participant) marshalJSON(reveal bool) ([]byte, error) {
	type wire Participant
	return marshalFields(wire(p), p.Extra, reveal, secretField{"tools", p.Tools, p.Tools != nil})
}

// UnmarshalJSON reads the participant, keeping the fields it does not name
// in Extra.
func (p *Participant) UnmarshalJSON(data []byte) error {
	type wire Participant
	var w wire
	extra, err := unmarshalWithExtra(data, &w)
	if err != nil {
		return err
	}
	*p = Participant(w)
	p.Extra = extra
	return nil
}

// Addressing says how Rally decides whether a person's message is for the
// agent.
type Addressing struct {
	// Mode is "auto" (ask the addressing model), "always" (every message is
	// for the agent) or "never". The server's default is "auto" with two or
	// more participants and "always" otherwise.
	Mode string `json:"mode,omitzero"`
	// Model is the addressing model, when not the server's own.
	Model string `json:"model,omitzero"`
	// AgentName is what the people call the agent.
	AgentName string `json:"agent_name,omitzero"`
	// Extra holds fields to send that this type does not name, and on a
	// value read from Rally, the fields it does not name.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the addressing settings with their Extra fields.
func (a Addressing) MarshalJSON() ([]byte, error) {
	type wire Addressing
	return marshalWithExtra(wire(a), a.Extra)
}

// UnmarshalJSON reads the settings, keeping the fields it does not name in
// Extra.
func (a *Addressing) UnmarshalJSON(data []byte) error {
	type wire Addressing
	var w wire
	extra, err := unmarshalWithExtra(data, &w)
	if err != nil {
		return err
	}
	*a = Addressing(w)
	a.Extra = extra
	return nil
}

// AddressingResult is how Rally decided whether the newest message was for
// the agent.
type AddressingResult struct {
	// Decision is "agent", "both", "people" or "unclear".
	Decision string `json:"decision"`
	// Source is "model" (the addressing model decided), "forced" (a mode
	// or reply setting decided) or "fallback".
	Source string `json:"source"`
	// Model is the addressing model that decided, when one did.
	Model string `json:"model,omitzero"`
}

// Reasoning asks a reasoning model for an effort level or a summary. Rally
// passes it to the model unchanged.
type Reasoning struct {
	Effort  string `json:"effort,omitzero"`
	Summary string `json:"summary,omitzero"`
}
