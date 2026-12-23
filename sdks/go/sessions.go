package rally

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"iter"
	"maps"
	"net/http"
	"net/url"
	"strconv"
)

// SessionService is the stateful shape: /v1/sessions. A session keeps the
// conversation on the server: an agent, participants with their own tools
// and MCP tokens, and an ordered event log.
type SessionService struct {
	config *config
	// Participants adds, replaces and removes a session's participants.
	Participants *ParticipantService
	// Events posts events to a session and lists them.
	Events *EventService
}

// Agent is a session's agent. Fields Rally does not read go to the model on
// every turn: set them in Extra, or Temperature, MaxOutputTokens and
// Reasoning.
type Agent struct {
	// Model is the model the agent runs on.
	Model string `json:"model"`
	// Instructions are the agent's instructions.
	Instructions string `json:"instructions,omitzero"`
	// Tools are the agent's shared tools, usable for anyone. An MCP
	// tool's token here is the agent's own.
	Tools []Tool `json:"tools,omitzero"`
	// Addressing decides whether each message is for the agent.
	Addressing *Addressing `json:"addressing,omitzero"`

	Temperature     *float64   `json:"temperature,omitzero"`
	MaxOutputTokens *int64     `json:"max_output_tokens,omitzero"`
	Reasoning       *Reasoning `json:"reasoning,omitzero"`

	// Extra holds fields to send that this type does not name, and on an
	// agent read from Rally, the fields it does not name as
	// json.RawMessage values.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the agent with its Extra fields, its MCP tokens and
// headers as "[redacted]". A call sends the values.
func (a Agent) MarshalJSON() ([]byte, error) { return a.marshalJSON(false) }

func (a Agent) marshalJSON(reveal bool) ([]byte, error) {
	type wire Agent
	return marshalFields(wire(a), a.Extra, reveal, secretField{"tools", a.Tools, a.Tools != nil})
}

// UnmarshalJSON reads the agent, keeping the fields it does not name in
// Extra.
func (a *Agent) UnmarshalJSON(data []byte) error {
	type wire Agent
	var w wire
	extra, err := unmarshalWithExtra(data, &w)
	if err != nil {
		return err
	}
	*a = Agent(w)
	a.Extra = extra
	return nil
}

// BudgetParam is a session's spending limit, in the unit of usage cost.
type BudgetParam struct {
	Limit float64 `json:"limit"`
}

// SessionNewParams is the body of POST /v1/sessions.
type SessionNewParams struct {
	Agent Agent `json:"agent"`
	// Participants are the people in the session. Each MCP tool here runs
	// with its owner's token, for its owner only.
	Participants []Participant `json:"participants,omitzero"`
	// Items seed the transcript; Rally stores them marked imported.
	Items []InputItem `json:"items,omitzero"`
	// Budget stops turns once the session's cost reaches its limit.
	Budget   *BudgetParam   `json:"budget,omitzero"`
	Metadata map[string]any `json:"metadata,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the params with their Extra fields, every MCP token
// and header as "[redacted]". A call sends the values.
func (p SessionNewParams) MarshalJSON() ([]byte, error) { return p.marshalJSON(false) }

func (p SessionNewParams) marshalJSON(reveal bool) ([]byte, error) {
	type wire SessionNewParams
	return marshalFields(wire(p), p.Extra, reveal,
		secretField{"agent", p.Agent, true},
		secretField{"participants", p.Participants, p.Participants != nil})
}

// SessionUpdateParams is the body of POST /v1/sessions/{id}. Each field set
// replaces the stored one as a whole.
type SessionUpdateParams struct {
	// Agent replaces the agent, its tools and their tokens included.
	Agent *Agent `json:"agent,omitzero"`
	// Budget sets a new limit.
	Budget *BudgetParam `json:"budget,omitzero"`
	// RemoveBudget removes the limit; it sends "budget": null.
	RemoveBudget bool `json:"-"`
	// Metadata replaces the metadata.
	Metadata map[string]any `json:"metadata,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the params with their Extra fields, every MCP token
// and header as "[redacted]". A call sends the values.
func (p SessionUpdateParams) MarshalJSON() ([]byte, error) { return p.marshalJSON(false) }

func (p SessionUpdateParams) marshalJSON(reveal bool) ([]byte, error) {
	type wire SessionUpdateParams
	extra := p.Extra
	if p.RemoveBudget {
		extra = make(map[string]any, len(p.Extra)+1)
		for name, value := range p.Extra {
			extra[name] = value
		}
		extra["budget"] = nil
	}
	return marshalFields(wire(p), extra, reveal, secretField{"agent", p.Agent, p.Agent != nil})
}

// Session statuses, the values of [Session.Status].
const (
	SessionStatusIdle           = "idle"
	SessionStatusInProgress     = "in_progress"
	SessionStatusRequiresAction = "requires_action"
	SessionStatusBudgetReached  = "budget_reached"
	SessionStatusFailed         = "failed"
)

// Session is a session as Rally returns it. MCP tokens are never returned.
type Session struct {
	ID     string `json:"id"`
	Object string `json:"object"`
	// Status is "idle", "in_progress", "requires_action", "budget_reached"
	// or "failed".
	Status       string        `json:"status"`
	Agent        Agent         `json:"agent"`
	Participants []Participant `json:"participants"`
	// Budget is nil when the session has no limit.
	Budget *Budget      `json:"budget"`
	Usage  SessionUsage `json:"usage"`
	// LastSequence is the sequence of the newest event.
	LastSequence int64          `json:"last_sequence"`
	Metadata     map[string]any `json:"metadata"`
	CreatedAt    int64          `json:"created_at"`
	// Raw is the session as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON reads the session and keeps its JSON in Raw.
func (s *Session) UnmarshalJSON(data []byte) error {
	type plain Session
	if err := json.Unmarshal(data, (*plain)(s)); err != nil {
		return err
	}
	s.Raw = rawCopy(data)
	return nil
}

// Budget is a session's limit and what it has used.
type Budget struct {
	Limit float64 `json:"limit"`
	Used  float64 `json:"used"`
}

// SessionUsage is a session's cost, in all and by the participant each turn
// acted for.
type SessionUsage struct {
	Cost          float64            `json:"cost"`
	ByParticipant map[string]float64 `json:"by_participant"`
}

// SessionUpdated is the session after an update, with the events the update
// stored. A raised budget can start a queued turn there: its events, and any
// error that stopped it, are only in this answer.
type SessionUpdated struct {
	Session
	Events []SessionEvent `json:"events"`
}

// UnmarshalJSON reads the session and the events beside it. Without it the
// embedded Session's UnmarshalJSON would be promoted and drop the events.
func (u *SessionUpdated) UnmarshalJSON(data []byte) error {
	var events struct {
		Events []SessionEvent `json:"events"`
	}
	if err := json.Unmarshal(data, &events); err != nil {
		return err
	}
	if err := json.Unmarshal(data, &u.Session); err != nil {
		return err
	}
	u.Events = events.Events
	return nil
}

// SessionDeleted confirms a deleted session.
type SessionDeleted struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Deleted bool   `json:"deleted"`
	// Raw is the answer as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON reads the answer and keeps its JSON in Raw.
func (d *SessionDeleted) UnmarshalJSON(data []byte) error {
	type plain SessionDeleted
	if err := json.Unmarshal(data, (*plain)(d)); err != nil {
		return err
	}
	d.Raw = rawCopy(data)
	return nil
}

// New creates a session.
//
// It is never retried, whatever [WithMaxRetries] says: Rally cannot tell a
// repeat from a new request, so a retry after a lost answer would create a
// second session.
func (s *SessionService) New(ctx context.Context, params SessionNewParams, opts ...Option) (*Session, error) {
	var out Session
	once := append(opts[:len(opts):len(opts)], WithMaxRetries(0))
	if err := s.config.with(once).doJSON(ctx, request{method: http.MethodPost, path: "/v1/sessions", body: params}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Get reads a session.
func (s *SessionService) Get(ctx context.Context, sessionID string, opts ...Option) (*Session, error) {
	var out Session
	if err := s.config.with(opts).doJSON(ctx, request{method: http.MethodGet, path: route("/v1/sessions/", sessionID)}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Update changes a session's agent, budget or metadata, and returns the
// session as it now is with the events the update stored.
func (s *SessionService) Update(ctx context.Context, sessionID string, params SessionUpdateParams, opts ...Option) (*SessionUpdated, error) {
	var out SessionUpdated
	if err := s.config.with(opts).doJSON(ctx, request{method: http.MethodPost, path: route("/v1/sessions/", sessionID), body: params}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Delete deletes a session, its events and its tokens.
func (s *SessionService) Delete(ctx context.Context, sessionID string, opts ...Option) (*SessionDeleted, error) {
	var out SessionDeleted
	if err := s.config.with(opts).doJSON(ctx, request{method: http.MethodDelete, path: route("/v1/sessions/", sessionID)}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ParticipantService is /v1/sessions/{id}/participants.
type ParticipantService struct {
	config *config
}

// ParticipantPutParams is a participant as a whole: a put adds them or
// replaces everything about them.
type ParticipantPutParams struct {
	Name         string         `json:"name"`
	Instructions string         `json:"instructions,omitzero"`
	Tools        []Tool         `json:"tools,omitzero"`
	Metadata     map[string]any `json:"metadata,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

// MarshalJSON writes the params with their Extra fields, every MCP token
// and header as "[redacted]". A call sends the values.
func (p ParticipantPutParams) MarshalJSON() ([]byte, error) { return p.marshalJSON(false) }

func (p ParticipantPutParams) marshalJSON(reveal bool) ([]byte, error) {
	type wire ParticipantPutParams
	return marshalFields(wire(p), p.Extra, reveal, secretField{"tools", p.Tools, p.Tools != nil})
}

// ParticipantPut is the participant as stored, with the events the put
// added to the session's log.
type ParticipantPut struct {
	Participant
	Events []SessionEvent `json:"events"`
	// Raw is the answer as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// MarshalJSON writes the participant's fields and the events beside them,
// as "events". Without it the embedded Participant's MarshalJSON
// would be promoted and drop the events.
func (p ParticipantPut) MarshalJSON() ([]byte, error) { return p.marshalJSON(false) }

func (p ParticipantPut) marshalJSON(reveal bool) ([]byte, error) {
	participant := p.Participant
	participant.Extra = make(map[string]any, len(p.Extra)+1)
	maps.Copy(participant.Extra, p.Extra)
	participant.Extra["events"] = p.Events
	return participant.marshalJSON(reveal)
}

// UnmarshalJSON reads the participant and the events beside it.
func (p *ParticipantPut) UnmarshalJSON(data []byte) error {
	var events struct {
		Events []SessionEvent `json:"events"`
	}
	if err := json.Unmarshal(data, &events); err != nil {
		return err
	}
	if err := json.Unmarshal(data, &p.Participant); err != nil {
		return err
	}
	delete(p.Extra, "events")
	if len(p.Extra) == 0 {
		p.Extra = nil
	}
	p.Events = events.Events
	p.Raw = rawCopy(data)
	return nil
}

// ParticipantDeleted confirms a removed participant, with the events the
// removal added to the session's log.
type ParticipantDeleted struct {
	ID      string         `json:"id"`
	Object  string         `json:"object"`
	Deleted bool           `json:"deleted"`
	Events  []SessionEvent `json:"events"`
	// Raw is the answer as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON reads the answer and keeps its JSON in Raw.
func (d *ParticipantDeleted) UnmarshalJSON(data []byte) error {
	type plain ParticipantDeleted
	if err := json.Unmarshal(data, (*plain)(d)); err != nil {
		return err
	}
	d.Raw = rawCopy(data)
	return nil
}

// Put adds a participant, or replaces one as a whole: name, instructions,
// tools and tokens.
func (s *ParticipantService) Put(ctx context.Context, sessionID, participantID string, params ParticipantPutParams, opts ...Option) (*ParticipantPut, error) {
	var out ParticipantPut
	r := request{method: http.MethodPut, path: route("/v1/sessions/", sessionID, "/participants/", participantID), body: params}
	if err := s.config.with(opts).doJSON(ctx, r, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Delete removes a participant and their tokens, and cancels any turn
// acting for them.
func (s *ParticipantService) Delete(ctx context.Context, sessionID, participantID string, opts ...Option) (*ParticipantDeleted, error) {
	var out ParticipantDeleted
	r := request{method: http.MethodDelete, path: route("/v1/sessions/", sessionID, "/participants/", participantID)}
	if err := s.config.with(opts).doJSON(ctx, r, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ClientEvent is an event the caller posts to a session: a
// [MessageEvent], [ToolResultEvent], [RespondEvent] or [CancelEvent].
type ClientEvent interface {
	// clientID is the event's id, and withClientID sets one.
	clientID() string
	withClientID(id string) ClientEvent
}

// MessageEvent is a person's message, or the developer's. Rally decides
// whether it is for the agent unless Reply says.
type MessageEvent struct {
	// ID is a client event id. An event posted twice with one id is
	// stored once.
	ID string `json:"id,omitzero"`
	// Author is the participant who wrote it; empty for the developer.
	Author string `json:"author,omitzero"`
	// Content is the message. It is always sent.
	Content Content `json:"content"`
	// Reply is "always" or "never" to decide without the addressing model,
	// or "auto".
	Reply string `json:"reply,omitzero"`
	// Delivery is "steer" to join the turn already running for Author at
	// its next step, or "queue".
	Delivery string `json:"delivery,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

// ToolResultEvent is the result of a function call the session handed to
// the caller.
type ToolResultEvent struct {
	ID     string `json:"id,omitzero"`
	CallID string `json:"call_id"`
	// Output is the result the model reads. It is always sent.
	Output  Content `json:"output"`
	IsError bool    `json:"is_error,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

// RespondEvent starts a turn now for the author of a message, overriding a
// rally:no_reply.
type RespondEvent struct {
	ID string `json:"id,omitzero"`
	// MessageID is the message to answer; empty for the newest message
	// from a person.
	MessageID string `json:"message_id,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

// CancelEvent stops the running turn, or the turn named.
type CancelEvent struct {
	ID     string `json:"id,omitzero"`
	TurnID string `json:"turn_id,omitzero"`
	// Extra holds fields to send that this type does not name.
	Extra map[string]any `json:"-"`
}

func (e MessageEvent) clientID() string    { return e.ID }
func (e ToolResultEvent) clientID() string { return e.ID }
func (e RespondEvent) clientID() string    { return e.ID }
func (e CancelEvent) clientID() string     { return e.ID }

func (e MessageEvent) withClientID(id string) ClientEvent    { e.ID = id; return e }
func (e ToolResultEvent) withClientID(id string) ClientEvent { e.ID = id; return e }
func (e RespondEvent) withClientID(id string) ClientEvent    { e.ID = id; return e }
func (e CancelEvent) withClientID(id string) ClientEvent     { e.ID = id; return e }

// MarshalJSON writes a session.input.message event.
func (e MessageEvent) MarshalJSON() ([]byte, error) {
	type plain MessageEvent
	return marshalWithExtra(struct {
		Type string `json:"type"`
		plain
	}{"session.input.message", plain(e)}, e.Extra)
}

// MarshalJSON writes a session.input.tool_result event.
func (e ToolResultEvent) MarshalJSON() ([]byte, error) {
	type plain ToolResultEvent
	return marshalWithExtra(struct {
		Type string `json:"type"`
		plain
	}{"session.input.tool_result", plain(e)}, e.Extra)
}

// MarshalJSON writes a session.input.respond event.
func (e RespondEvent) MarshalJSON() ([]byte, error) {
	type plain RespondEvent
	return marshalWithExtra(struct {
		Type string `json:"type"`
		plain
	}{"session.input.respond", plain(e)}, e.Extra)
}

// MarshalJSON writes a session.input.cancel event.
func (e CancelEvent) MarshalJSON() ([]byte, error) {
	type plain CancelEvent
	return marshalWithExtra(struct {
		Type string `json:"type"`
		plain
	}{"session.input.cancel", plain(e)}, e.Extra)
}

// EventNewParams is the body of POST /v1/sessions/{id}/events.
type EventNewParams struct {
	Events []ClientEvent `json:"events"`
}

// EventListParams is the query of GET /v1/sessions/{id}/events.
type EventListParams struct {
	// After returns events with a sequence greater than this; nil for
	// from the start.
	After *int64
	// Limit returns at most this many events; nil for 500. HasMore says
	// whether more follow.
	Limit *int64
}

// EventList is the events a post stored, and while it ran a turn, the
// events that turn stored.
type EventList struct {
	Object string         `json:"object"`
	Data   []SessionEvent `json:"data"`
	// Raw is the answer as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON reads the list and keeps its JSON in Raw.
func (l *EventList) UnmarshalJSON(data []byte) error {
	type plain EventList
	if err := json.Unmarshal(data, (*plain)(l)); err != nil {
		return err
	}
	l.Raw = rawCopy(data)
	return nil
}

// EventPage is a page of a session's stored events, oldest first.
type EventPage struct {
	Object string         `json:"object"`
	Data   []SessionEvent `json:"data"`
	// LastSequence is the sequence to pass as After for the next page.
	LastSequence int64 `json:"last_sequence"`
	// HasMore is set when the page was cut at the limit.
	HasMore bool `json:"has_more"`
	// Raw is the answer as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON reads the page and keeps its JSON in Raw.
func (p *EventPage) UnmarshalJSON(data []byte) error {
	type plain EventPage
	if err := json.Unmarshal(data, (*plain)(p)); err != nil {
		return err
	}
	p.Raw = rawCopy(data)
	return nil
}

// Session event types.
const (
	EventItemDone            = "session.item.done"
	EventItemAdded           = "session.item.added"
	EventTurnOutputTextDelta = "session.turn.output_text.delta"
	EventTurnCreated         = "session.turn.created"
	EventTurnQueued          = "session.turn.queued"
	EventTurnCompleted       = "session.turn.completed"
	EventTurnFailed          = "session.turn.failed"
	EventTurnCancelled       = "session.turn.cancelled"
	EventTurnInterrupted     = "session.turn.interrupted"
	EventRequiresAction      = "session.requires_action"
	EventSessionIdle         = "session.idle"
	EventSessionInProgress   = "session.in_progress"
	EventBudgetReached       = "session.budget_reached"
	EventToolResultRejected  = "session.tool_result.rejected"
	EventParticipantJoined   = "session.participant.joined"
	EventParticipantUpdated  = "session.participant.updated"
	EventParticipantLeft     = "session.participant.left"
	EventCredentialRejected  = "session.credential.rejected"
	EventMessageRequeued     = "session.message.requeued"
)

// SessionEvent is one event of a session: a stored event, which has an ID
// and a Sequence, or, only while streaming, a live session.item.added or
// session.turn.output_text.delta event, which has neither. Which other
// fields are set depends on Type:
//
//   - session.item.done: Item, and Addressing on a person's message.
//   - session.item.added: Item, as it starts.
//   - session.turn.output_text.delta: ItemID, Delta.
//   - session.turn.created and .queued: OnBehalfOf, MessageID, and Behind
//     on a queued turn.
//   - session.turn.completed, .failed, .cancelled, .interrupted: Usage, and
//     Error on a failed turn, IncompleteDetails on a turn cut short,
//     CallIDs on an interrupted one.
//   - session.requires_action: CallIDs, each with when it expires.
//   - session.tool_result.rejected: CallID, Reason.
//   - session.participant.joined, .updated, .left: Participant.
//   - session.credential.rejected: ParticipantID, ServerLabel.
//   - session.message.requeued: MessageID.
type SessionEvent struct {
	ID       string `json:"id"`
	Sequence int64  `json:"sequence"`
	Type     string `json:"type"`
	// TurnID is the turn the event belongs to; empty for none.
	TurnID    string `json:"turn_id"`
	CreatedAt int64  `json:"created_at"`

	Item       *OutputItem       `json:"item"`
	Addressing *AddressingResult `json:"addressing"`
	ItemID     string            `json:"item_id"`
	Delta      string            `json:"delta"`

	OnBehalfOf *string `json:"on_behalf_of"`
	MessageID  string  `json:"message_id"`
	Behind     string  `json:"behind"`

	Usage             *TurnUsage         `json:"usage"`
	Error             *ErrorDetail       `json:"error"`
	IncompleteDetails *IncompleteDetails `json:"incomplete_details"`
	CallIDs           []WaitingCall      `json:"call_ids"`

	CallID string `json:"call_id"`
	Reason string `json:"reason"`

	Participant   *Participant `json:"participant"`
	ParticipantID string       `json:"participant_id"`
	ServerLabel   string       `json:"server_label"`

	// Raw is the event as Rally sent it.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON reads the event and keeps its JSON in Raw.
func (e *SessionEvent) UnmarshalJSON(data []byte) error {
	type plain SessionEvent
	if err := json.Unmarshal(data, (*plain)(e)); err != nil {
		return err
	}
	e.Raw = rawCopy(data)
	return nil
}

// TurnUsage is what one turn used.
type TurnUsage struct {
	Cost         float64 `json:"cost"`
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	// Participant is who the turn acted for; nil for no one.
	Participant *string `json:"participant"`
}

// WaitingCall is a function call a turn is waiting on, or was when it was
// interrupted.
type WaitingCall struct {
	CallID string `json:"call_id"`
	// ExpiresAt is when Rally stops waiting for the result, in Unix
	// seconds; 0 when not given.
	ExpiresAt int64 `json:"expires_at"`
}

// UnmarshalJSON reads {"call_id", "expires_at"}, or a bare call id string,
// the form an interrupted turn lists its calls in.
func (w *WaitingCall) UnmarshalJSON(data []byte) error {
	if trimmed := bytes.TrimSpace(data); len(trimmed) > 0 && trimmed[0] == '"' {
		*w = WaitingCall{}
		return json.Unmarshal(trimmed, &w.CallID)
	}
	type plain WaitingCall
	return json.Unmarshal(data, (*plain)(w))
}

// EventService is /v1/sessions/{id}/events.
type EventService struct {
	config *config
}

// New posts events and waits for the turn they start to end or to need a
// function result; a turn queued behind another returns at once with
// session.turn.queued. It returns every event the request stored.
func (s *EventService) New(ctx context.Context, sessionID string, params EventNewParams, opts ...Option) (*EventList, error) {
	cfg := s.config.with(opts)
	var out EventList
	r := request{method: http.MethodPost, path: route("/v1/sessions/", sessionID, "/events"), body: cfg.eventBody(params)}
	if err := cfg.doJSON(ctx, r, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// NewStreaming posts events and streams what they cause as it happens: the
// stored events, and while a turn runs in this request, session.item.added
// and text deltas. A request Rally refuses returns its error here, before
// any event is read.
func (s *EventService) NewStreaming(ctx context.Context, sessionID string, params EventNewParams, opts ...Option) (*Stream[SessionEvent], error) {
	cfg := s.config.with(opts)
	r := request{method: http.MethodPost, path: route("/v1/sessions/", sessionID, "/events"), body: cfg.eventBody(params)}
	res, err := cfg.send(ctx, r, true)
	if err != nil {
		return nil, err
	}
	// The stream ends when the request's work ends; no one event marks it.
	return newStream(ctx, res, nil, decodeSessionEvent), nil
}

// List reads stored events after a sequence, oldest first.
func (s *EventService) List(ctx context.Context, sessionID string, params EventListParams, opts ...Option) (*EventPage, error) {
	query := url.Values{}
	if params.After != nil {
		query.Set("after", strconv.FormatInt(*params.After, 10))
	}
	if params.Limit != nil {
		query.Set("limit", strconv.FormatInt(*params.Limit, 10))
	}
	var out EventPage
	r := request{method: http.MethodGet, path: route("/v1/sessions/", sessionID, "/events"), query: query}
	if err := s.config.with(opts).doJSON(ctx, r, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// All returns the stored events after params.After, oldest first, to the end
// of the log, as an iterator for range. It reads a page of params.Limit
// events at a time, each when the loop reaches it. An error is the last
// pair, with a zero event.
//
//	for event, err := range client.Sessions.Events.All(ctx, session.ID, rally.EventListParams{}) {
//		if err != nil {
//			return err
//		}
//		fmt.Println(event.Sequence, event.Type)
//	}
func (s *EventService) All(ctx context.Context, sessionID string, params EventListParams, opts ...Option) iter.Seq2[SessionEvent, error] {
	return func(yield func(SessionEvent, error) bool) {
		params := params // each range starts at the caller's After
		for {
			page, err := s.List(ctx, sessionID, params, opts...)
			if err != nil {
				yield(SessionEvent{}, err)
				return
			}
			for _, event := range page.Data {
				if !yield(event, nil) {
					return
				}
			}
			// An empty page has nothing to read on from: with a Limit of 0
			// it would be asked for again forever.
			if !page.HasMore || len(page.Data) == 0 {
				return
			}
			after := page.LastSequence
			params.After = &after
		}
	}
}

func decodeSessionEvent(data []byte, eventType string) (SessionEvent, error) {
	var event SessionEvent
	if err := json.Unmarshal(data, &event); err != nil {
		return SessionEvent{}, err
	}
	event.Type = eventType
	return event, nil
}

// eventBody is the post's body. With retries on, each event without an id
// gets one, so a retried post is stored once; the caller's slice is not
// changed.
func (c *config) eventBody(params EventNewParams) EventNewParams {
	if c.maxRetries == 0 {
		return params
	}
	events := make([]ClientEvent, len(params.Events))
	for i, event := range params.Events {
		if event != nil && event.clientID() == "" {
			event = event.withClientID(newClientID())
		}
		events[i] = event
	}
	return EventNewParams{Events: events}
}

// newClientID is a random UUID, version 4.
func newClientID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
