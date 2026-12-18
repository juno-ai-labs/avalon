//! The stateful shape: `/v1/sessions`, its participants and its events.

use std::collections::BTreeMap;

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};

use super::common::{Addressing, AddressingMode, AddressingResult, Participant, Tool};
use super::items::{Item, MessageContent, ToolOutput};
use super::macros::{nullable, string_enum, tagged_enum};
use super::responses::IncompleteDetails;

/// A session's agent: the model, its instructions, the shared tools, and how
/// Rally decides whether a message is for it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Agent {
    /// The model, as the upstream names it.
    pub model: String,
    /// The developer's instructions to the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    /// Shared tools: every participant's turns may use them. A session
    /// returns MCP entries without their tokens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<Tool>>,
    /// How Rally decides whether a message is for the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addressing: Option<Addressing>,
    /// Fields Rally passes through to the model, such as `temperature`.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Agent {
    /// An agent on a model.
    pub fn new(model: impl Into<String>) -> Self {
        Self {
            model: model.into(),
            ..Self::default()
        }
    }

    /// Sets the agent's shared tools.
    pub fn with_tools(mut self, tools: impl IntoIterator<Item = Tool>) -> Self {
        self.tools = Some(tools.into_iter().collect());
        self
    }

    /// Sets the developer's instructions to the agent.
    pub fn with_instructions(mut self, instructions: impl Into<String>) -> Self {
        self.instructions = Some(instructions.into());
        self
    }
}

/// A spending limit, in the unit of [`Usage::cost`](crate::types::Usage::cost).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Budget {
    /// The most the session may spend.
    pub limit: f64,
}

/// A request to `POST /v1/sessions`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateSessionRequest {
    /// The agent.
    pub agent: Agent,
    /// The people, each with their own tools.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub participants: Option<Vec<Participant>>,
    /// A transcript to start from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<Item>>,
    /// A spending limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget: Option<Budget>,
    /// The developer's own data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl CreateSessionRequest {
    /// A session with an agent.
    pub fn new(agent: Agent) -> Self {
        Self {
            agent,
            ..Self::default()
        }
    }

    /// Sets the people.
    pub fn with_participants(
        mut self,
        participants: impl IntoIterator<Item = Participant>,
    ) -> Self {
        self.participants = Some(participants.into_iter().collect());
        self
    }
}

/// A request to `POST /v1/sessions/{session_id}`. Fields left out are kept.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct UpdateSessionRequest {
    /// A new agent, replacing the old one whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<Agent>,
    /// `Some(Some(budget))` sets a limit, `Some(None)` removes it, `None` keeps it.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "nullable")]
    pub budget: Option<Option<Budget>>,
    /// New metadata, replacing the old.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A request to `PUT /v1/sessions/{session_id}/participants/{participant_id}`,
/// which adds the participant or replaces them whole.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PutParticipantRequest {
    /// The name the agent and the other people know them by.
    pub name: String,
    /// Instructions that apply when the agent acts for this person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    /// Personal tools.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<Tool>>,
    /// The developer's own data about this person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl PutParticipantRequest {
    /// A participant with a name.
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            ..Self::default()
        }
    }
}

string_enum! {
    /// Where a session is.
    pub enum SessionStatus {
        /// Nothing is running.
        Idle => "idle",
        /// A turn is running.
        InProgress => "in_progress",
        /// A turn waits on function results from the developer.
        RequiresAction => "requires_action",
        /// The budget is spent; messages are answered with `rally:no_reply`.
        BudgetReached => "budget_reached",
        /// The session failed.
        Failed => "failed",
    }
}

/// A session, as `GET /v1/sessions/{session_id}` returns it. Tokens are
/// write-only and never appear.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Session {
    /// The session's id.
    pub id: String,
    /// Always `session`.
    pub object: String,
    /// Where it is.
    pub status: SessionStatus,
    /// The agent.
    pub agent: Agent,
    /// The people.
    #[serde(default)]
    pub participants: Vec<SessionParticipant>,
    /// The spending limit and what is spent, when there is a limit.
    #[serde(default)]
    pub budget: Option<SessionBudget>,
    /// What the session has cost.
    #[serde(default)]
    pub usage: SessionUsage,
    /// The sequence of the newest event.
    pub last_sequence: u64,
    /// The developer's own data.
    #[serde(default)]
    pub metadata: Map<String, Value>,
    /// When it was created, in Unix seconds.
    pub created_at: i64,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A person in a session, as the session returns them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionParticipant {
    /// The participant's id.
    pub id: String,
    /// `session.participant` on a session; absent inside an event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object: Option<String>,
    /// Their name.
    pub name: String,
    /// Instructions that apply when the agent acts for them.
    #[serde(default)]
    pub instructions: Option<String>,
    /// Their personal tools, MCP entries without tokens.
    #[serde(default)]
    pub tools: Vec<Tool>,
    /// The developer's own data about them.
    #[serde(default)]
    pub metadata: Map<String, Value>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A session's spending limit and what is spent.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionBudget {
    /// The limit, in the unit of [`Usage::cost`](crate::types::Usage::cost).
    pub limit: f64,
    /// What is spent.
    pub used: f64,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// What a session has cost.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SessionUsage {
    /// The whole cost, in the unit of [`Usage::cost`](crate::types::Usage::cost).
    #[serde(default)]
    pub cost: f64,
    /// The cost of the turns that acted for each participant, by id.
    #[serde(default)]
    pub by_participant: BTreeMap<String, f64>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// What `POST /v1/sessions/{session_id}` returns: the session, and the events
/// the update wrote. A raised budget can start a queued turn there; its
/// events, and any error that stopped it, are only in this answer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct UpdatedSession {
    /// The session as it now is.
    #[serde(flatten)]
    pub session: Session,
    /// What the update stored, in order; empty when it started no turn.
    #[serde(default)]
    pub events: Vec<SessionEvent>,
}

/// What `DELETE /v1/sessions/{session_id}` returns.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DeletedSession {
    /// The session's id.
    pub id: String,
    /// Always `session.deleted`.
    pub object: String,
    /// Always true.
    pub deleted: bool,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// What a participant `PUT` returns: the participant, and the events the
/// change wrote.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PutParticipantResponse {
    /// The participant as stored.
    #[serde(flatten)]
    pub participant: SessionParticipant,
    /// `session.participant.joined` or `session.participant.updated`.
    pub events: Vec<SessionEvent>,
}

/// What a participant `DELETE` returns.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DeletedParticipant {
    /// The participant's id.
    pub id: String,
    /// Always `session.participant.deleted`.
    pub object: String,
    /// Always true.
    pub deleted: bool,
    /// `session.participant.left`, and a cancelled turn if one acted for them.
    #[serde(default)]
    pub events: Vec<SessionEvent>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

string_enum! {
    /// How a message reaches a turn that is already running for its author.
    pub enum Delivery {
        /// It waits for its own turn. The default.
        Queue => "queue",
        /// It joins the running turn at its next step.
        Steer => "steer",
    }
}

tagged_enum! {
    untyped: None;
    /// An event a client posts to a session.
    pub enum ClientEvent {
        /// A message from a participant or the developer.
        Message(InputMessage) => "session.input.message",
        /// The result of a function call the turn handed back.
        ToolResult(ToolResult) => "session.input.tool_result",
        /// Asks the agent to answer a message it was not going to answer.
        Respond(Respond) => "session.input.respond",
        /// Cancels a turn.
        Cancel(Cancel) => "session.input.cancel",
    }
}

impl From<InputMessage> for ClientEvent {
    fn from(event: InputMessage) -> Self {
        Self::Message(event)
    }
}

impl From<ToolResult> for ClientEvent {
    fn from(event: ToolResult) -> Self {
        Self::ToolResult(event)
    }
}

impl From<Respond> for ClientEvent {
    fn from(event: Respond) -> Self {
        Self::Respond(event)
    }
}

impl From<Cancel> for ClientEvent {
    fn from(event: Cancel) -> Self {
        Self::Cancel(event)
    }
}

impl ClientEvent {
    /// The client event id, if the event has one. A repeated id is stored once.
    pub fn id(&self) -> Option<&str> {
        match self {
            Self::Message(event) => event.id.as_deref(),
            Self::ToolResult(event) => event.id.as_deref(),
            Self::Respond(event) => event.id.as_deref(),
            Self::Cancel(event) => event.id.as_deref(),
            Self::Other(map) => map.get("id").and_then(Value::as_str),
        }
    }

    /// Gives the event `id` unless it already has one.
    pub(crate) fn ensure_id(&mut self, id: impl FnOnce() -> String) {
        let slot = match self {
            Self::Message(event) => &mut event.id,
            Self::ToolResult(event) => &mut event.id,
            Self::Respond(event) => &mut event.id,
            Self::Cancel(event) => &mut event.id,
            Self::Other(map) => {
                if !map.contains_key("id") {
                    map.insert("id".to_owned(), Value::String(id()));
                }
                return;
            }
        };
        if slot.is_none() {
            *slot = Some(id());
        }
    }
}

/// A message from a participant or the developer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InputMessage {
    /// A client event id. A repeated id is stored once, so a retried post is safe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The participant who wrote it. Left out, it is the developer's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    /// What it says.
    pub content: MessageContent,
    /// Overrides the agent's addressing mode for this message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<AddressingMode>,
    /// How it reaches a turn already running for its author.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery: Option<Delivery>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl InputMessage {
    /// A message with content.
    pub fn new(content: impl Into<MessageContent>) -> Self {
        Self {
            id: None,
            author: None,
            content: content.into(),
            reply: None,
            delivery: None,
            extra: Map::new(),
        }
    }

    /// Sets the participant who wrote it.
    pub fn with_author(mut self, participant_id: impl Into<String>) -> Self {
        self.author = Some(participant_id.into());
        self
    }
}

/// The result of a function call the turn handed back.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ToolResult {
    /// A client event id. A repeated id is stored once, so a retried post is safe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The `call_id` of the call this answers.
    pub call_id: String,
    /// The result.
    pub output: ToolOutput,
    /// Whether the result is an error.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl ToolResult {
    /// The result for a call.
    pub fn new(call_id: impl Into<String>, output: impl Into<ToolOutput>) -> Self {
        Self {
            id: None,
            call_id: call_id.into(),
            output: output.into(),
            is_error: None,
            extra: Map::new(),
        }
    }
}

/// Asks the agent to answer a message it was not going to answer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Respond {
    /// A client event id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The message to answer. Left out, the newest user message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Cancels a turn.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Cancel {
    /// A client event id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The turn to cancel. Left out, the running one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A request to `POST /v1/sessions/{session_id}/events`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PostEventsRequest {
    /// The events, at least one.
    pub events: Vec<ClientEvent>,
}

impl PostEventsRequest {
    /// A request posting these events.
    pub fn new(events: impl IntoIterator<Item = ClientEvent>) -> Self {
        Self {
            events: events.into_iter().collect(),
        }
    }
}

impl From<ClientEvent> for PostEventsRequest {
    fn from(event: ClientEvent) -> Self {
        Self {
            events: vec![event],
        }
    }
}

impl From<InputMessage> for PostEventsRequest {
    fn from(event: InputMessage) -> Self {
        Self {
            events: vec![ClientEvent::Message(event)],
        }
    }
}

impl From<ToolResult> for PostEventsRequest {
    fn from(event: ToolResult) -> Self {
        Self {
            events: vec![ClientEvent::ToolResult(event)],
        }
    }
}

/// Which events `GET /v1/sessions/{session_id}/events` returns.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ListEventsQuery {
    /// Only events with a sequence above this one. Left out, from the start.
    pub after: Option<u64>,
    /// At most this many. Left out, 500; `has_more` says whether more follow.
    pub limit: Option<u64>,
}

/// What a non-streamed `POST /v1/sessions/{session_id}/events` returns: the
/// events the request wrote and the turns it ran, in order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EventList {
    /// Always `list`.
    pub object: String,
    /// The events.
    pub data: Vec<SessionEvent>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// One page of `GET /v1/sessions/{session_id}/events`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EventPage {
    /// Always `list`.
    pub object: String,
    /// The events, by sequence.
    pub data: Vec<SessionEvent>,
    /// The sequence of the last event on the page, or `after` when it is empty.
    /// Pass it as `after` to read the next page.
    pub last_sequence: u64,
    /// Whether the page was cut at `limit`, so more may follow.
    pub has_more: bool,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// One session event.
///
/// A stored event has an `id`, a `sequence` and a `created_at`. A live event,
/// sent only while streaming (an item starting, a text delta), has none of
/// them. `turn_id` names the turn the event belongs to, when it belongs to one.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionEvent {
    /// The stored event's id.
    pub id: Option<String>,
    /// The stored event's position in the session's log.
    pub sequence: Option<u64>,
    /// The turn the event belongs to.
    pub turn_id: Option<String>,
    /// When the event was stored, in Unix seconds.
    pub created_at: Option<i64>,
    /// What happened, by type.
    pub data: SessionEventData,
}

impl SessionEvent {
    /// The event's `type`, as it is on the wire.
    pub fn type_name(&self) -> &str {
        self.data.type_name()
    }
}

impl Serialize for SessionEvent {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::Error as _;
        let mut map = match serde_json::to_value(&self.data).map_err(S::Error::custom)? {
            Value::Object(map) => map,
            _ => {
                return Err(S::Error::custom(
                    "a session event must serialize as an object",
                ));
            }
        };
        if let Some(id) = &self.id {
            map.insert("id".to_owned(), Value::from(id.as_str()));
        }
        if let Some(sequence) = self.sequence {
            map.insert("sequence".to_owned(), Value::from(sequence));
        }
        map.insert(
            "turn_id".to_owned(),
            self.turn_id.as_deref().map_or(Value::Null, Value::from),
        );
        if let Some(created_at) = self.created_at {
            map.insert("created_at".to_owned(), Value::from(created_at));
        }
        map.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for SessionEvent {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut map = Map::deserialize(deserializer)?;
        let mut take = |name: &str| map.remove(name).filter(|value| !value.is_null());
        let id = take("id")
            .map(String::deserialize)
            .transpose()
            .map_err(|error| D::Error::custom(format!("id: {error}")))?;
        let sequence = take("sequence")
            .map(u64::deserialize)
            .transpose()
            .map_err(|error| D::Error::custom(format!("sequence: {error}")))?;
        let turn_id = take("turn_id")
            .map(String::deserialize)
            .transpose()
            .map_err(|error| D::Error::custom(format!("turn_id: {error}")))?;
        let created_at = take("created_at")
            .map(i64::deserialize)
            .transpose()
            .map_err(|error| D::Error::custom(format!("created_at: {error}")))?;
        let data = SessionEventData::deserialize(Value::Object(map)).map_err(D::Error::custom)?;
        Ok(Self {
            id,
            sequence,
            turn_id,
            created_at,
            data,
        })
    }
}

tagged_enum! {
    untyped: None;
    /// What a session event says happened, by its `type`.
    ///
    /// A streamed `error` event is not yielded: the stream returns it as an
    /// [`Error`](crate::Error) instead. One in a list is
    /// [`SessionEventData::Error`].
    pub enum SessionEventData {
        /// An item finished and was stored: a message, a call, a result, a note.
        ItemDone(ItemDone) => "session.item.done",
        /// An item started. Live: sent only while streaming.
        ItemAdded(ItemAdded) => "session.item.added",
        /// More of the agent's text. Live: sent only while streaming.
        OutputTextDelta(TurnOutputTextDelta) => "session.turn.output_text.delta",
        /// A turn was created to answer a message.
        TurnCreated(TurnCreated) => "session.turn.created",
        /// A turn waits behind another.
        TurnQueued(TurnQueued) => "session.turn.queued",
        /// A turn finished.
        TurnCompleted(TurnEnded) => "session.turn.completed",
        /// A turn failed.
        TurnFailed(TurnFailed) => "session.turn.failed",
        /// A turn was cancelled.
        TurnCancelled(TurnEnded) => "session.turn.cancelled",
        /// A turn's request went away before it finished.
        TurnInterrupted(TurnInterrupted) => "session.turn.interrupted",
        /// A turn waits on function results from the developer.
        RequiresAction(RequiresAction) => "session.requires_action",
        /// A turn started running.
        InProgress(StatusChanged) => "session.in_progress",
        /// Nothing is running.
        Idle(StatusChanged) => "session.idle",
        /// The budget is spent.
        BudgetReached(StatusChanged) => "session.budget_reached",
        /// A participant joined.
        ParticipantJoined(ParticipantChanged) => "session.participant.joined",
        /// A participant was replaced.
        ParticipantUpdated(ParticipantChanged) => "session.participant.updated",
        /// A participant left.
        ParticipantLeft(ParticipantLeft) => "session.participant.left",
        /// An MCP server refused a token.
        CredentialRejected(CredentialRejected) => "session.credential.rejected",
        /// A posted tool result was not taken.
        ToolResultRejected(ToolResultRejected) => "session.tool_result.rejected",
        /// A steered message missed its turn and was queued for its own.
        MessageRequeued(MessageRequeued) => "session.message.requeued",
        /// The request failed after Rally accepted it. Not stored, so never
        /// in [`Events::list`](crate::Events::list).
        Error(ErrorEvent) => "error",
    }
}

/// An item finished and was stored.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ItemDone {
    /// The item.
    pub item: Item,
    /// For a person's message, who Rally decided it was for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addressing: Option<AddressingResult>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// An item started.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ItemAdded {
    /// The item. A message has no content yet.
    pub item: Item,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// More of the agent's text.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnOutputTextDelta {
    /// The message's id.
    pub item_id: String,
    /// The new text.
    pub delta: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A turn was created to answer a message.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnCreated {
    /// The participant the turn acts for; `None` for no one.
    #[serde(default)]
    pub on_behalf_of: Option<String>,
    /// The message it answers.
    #[serde(default)]
    pub message_id: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A turn waits behind another.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnQueued {
    /// The participant the turn acts for; `None` for no one.
    #[serde(default)]
    pub on_behalf_of: Option<String>,
    /// The message it answers.
    #[serde(default)]
    pub message_id: Option<String>,
    /// The turn it waits behind.
    #[serde(default)]
    pub behind: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// What a turn cost.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnUsage {
    /// The cost, in the unit of [`Usage::cost`](crate::types::Usage::cost).
    #[serde(default)]
    pub cost: f64,
    /// Tokens the model read.
    #[serde(default)]
    pub input_tokens: u64,
    /// Tokens the model wrote.
    #[serde(default)]
    pub output_tokens: u64,
    /// The participant the turn acted for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub participant: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A turn finished or was cancelled.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnEnded {
    /// What it cost.
    #[serde(default)]
    pub usage: TurnUsage,
    /// Why it stopped early, when it did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub incomplete_details: Option<IncompleteDetails>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Why a turn failed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnError {
    /// The machine-readable reason, such as `budget_reached`.
    #[serde(default)]
    pub code: Option<String>,
    /// The reason, in words.
    #[serde(default)]
    pub message: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A request failed after Rally accepted it, so its answer was already a
/// 200: the events before it were stored, and this says why the rest were
/// not. Rally sends it as `{"type": "error", "error": {"code", "message"}}`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ErrorEvent {
    /// Why, as `code` and `message`.
    #[serde(default)]
    pub error: TurnError,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A turn failed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnFailed {
    /// What it cost.
    #[serde(default)]
    pub usage: TurnUsage,
    /// Why.
    #[serde(default)]
    pub error: TurnError,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A turn's request went away before it finished.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TurnInterrupted {
    /// What it cost.
    #[serde(default)]
    pub usage: TurnUsage,
    /// MCP calls that were running, whose outcome is unknown.
    #[serde(default)]
    pub call_ids: Vec<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A function call a turn waits on.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct WaitingCall {
    /// The call's id: answer it with a [`ToolResult`] for this id.
    pub call_id: String,
    /// When Rally stops waiting, in Unix seconds.
    pub expires_at: i64,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A turn waits on function results from the developer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RequiresAction {
    /// The calls it waits on.
    pub call_ids: Vec<WaitingCall>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The session's status changed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct StatusChanged {
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A participant joined or was replaced.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ParticipantChanged {
    /// The participant as stored.
    pub participant: SessionParticipant,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The participant that left.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ParticipantRef {
    /// Their id.
    pub id: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A participant left.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ParticipantLeft {
    /// Who.
    pub participant: ParticipantRef,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// An MCP server refused a token.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CredentialRejected {
    /// Whose token; `None` for the agent's shared one.
    #[serde(default)]
    pub participant_id: Option<String>,
    /// The server's label.
    pub server_label: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A posted tool result was not taken.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ToolResultRejected {
    /// The call it answered.
    pub call_id: String,
    /// `not_waiting` or `overtime`.
    pub reason: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A steered message missed its turn and was queued for its own.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct MessageRequeued {
    /// The message.
    pub message_id: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
