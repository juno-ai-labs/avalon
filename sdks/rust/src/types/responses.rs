//! The stateless shape: `POST /v1/responses` and `POST /v1/responses/compact`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::common::{Addressing, AddressingResult, Participant, Tool, Usage};
use super::items::{ContentPart, Input, Item};
use super::macros::{string_enum, tagged_enum};

/// A request to `POST /v1/responses`: what OpenAI's Responses API takes, plus
/// Rally's `participants` and `addressing`.
///
/// Every field the server defaults is optional and left out unless set: the
/// server owns defaults. Settings Rally passes to the model (`temperature`,
/// `reasoning`, `max_output_tokens` and the rest) go in `extra`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateResponseRequest {
    /// The model, as the upstream names it, such as `openai/gpt-5-mini`.
    pub model: String,
    /// The transcript, or one user message as text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<Input>,
    /// The developer's instructions to the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    /// The people in the conversation. With two or more, Rally decides
    /// whether each new message is for the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub participants: Option<Vec<Participant>>,
    /// How Rally decides whether a message is for the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addressing: Option<Addressing>,
    /// Shared function tools. Personal tools go on a participant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<Tool>>,
    /// Fields Rally passes through to the model, such as `temperature`.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl CreateResponseRequest {
    /// A request for a model with an input.
    pub fn new(model: impl Into<String>, input: impl Into<Input>) -> Self {
        Self {
            model: model.into(),
            input: Some(input.into()),
            ..Self::default()
        }
    }
}

/// A request to `POST /v1/responses/compact`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CompactRequest {
    /// The model that writes the summary.
    pub model: String,
    /// The transcript to compact.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<Input>,
    /// The agent's instructions, so the summary keeps what they make relevant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    /// The people the transcript's `author` fields name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub participants: Option<Vec<Participant>>,
    /// A cache key for the summary call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_cache_key: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl CompactRequest {
    /// A request to compact a transcript with a model.
    pub fn new(model: impl Into<String>, input: impl Into<Input>) -> Self {
        Self {
            model: model.into(),
            input: Some(input.into()),
            ..Self::default()
        }
    }
}

string_enum! {
    /// Where a response is.
    pub enum ResponseStatus {
        /// Finished.
        Completed => "completed",
        /// Stopped early; `incomplete_details` says why.
        Incomplete => "incomplete",
        /// Still running, in a stream.
        InProgress => "in_progress",
        /// Failed; `error` says why.
        Failed => "failed",
        /// Waiting to run.
        Queued => "queued",
        /// Cancelled.
        Cancelled => "cancelled",
    }
}

/// A complete Open Responses response object, with Rally's `addressing`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Response {
    /// The response's id.
    pub id: String,
    /// Always `response`.
    pub object: String,
    /// When it was created, in Unix seconds.
    pub created_at: i64,
    /// The model the request named.
    pub model: String,
    /// Where it is.
    pub status: ResponseStatus,
    /// When it finished, in Unix seconds.
    #[serde(default)]
    pub completed_at: Option<i64>,
    /// Why it failed.
    #[serde(default)]
    pub error: Option<ResponseError>,
    /// Why it stopped early.
    #[serde(default)]
    pub incomplete_details: Option<IncompleteDetails>,
    /// The tools the model was shown, a personal tool with its ownership note.
    #[serde(default)]
    pub tools: Vec<Tool>,
    /// The output items.
    #[serde(default)]
    pub output: Vec<Item>,
    /// Who the newest message was for, when Rally decided it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addressing: Option<AddressingResult>,
    /// Token counts and cost. `None` while a streamed response runs.
    #[serde(default)]
    pub usage: Option<Usage>,
    /// The settings the response reports (`temperature`, `tool_choice` and
    /// the rest) and fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Response {
    /// The text of the output's messages, joined, as OpenAI's SDKs define it:
    /// every `output_text` part of every `message` item, in order.
    pub fn output_text(&self) -> String {
        self.output
            .iter()
            .filter_map(|item| match item {
                Item::Message(message) => Some(message),
                _ => None,
            })
            .flat_map(|message| match &message.content {
                super::items::MessageContent::Parts(parts) => parts.as_slice(),
                super::items::MessageContent::Text(_) => &[],
            })
            .filter_map(|part| match part {
                ContentPart::OutputText(part) => Some(part.text.as_str()),
                _ => None,
            })
            .collect()
    }
}

/// Why a response failed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ResponseError {
    /// The machine-readable reason.
    #[serde(default)]
    pub code: Option<String>,
    /// The reason, in words.
    #[serde(default)]
    pub message: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Why a response or a turn stopped early.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IncompleteDetails {
    /// The reason, such as `max_output_tokens`.
    #[serde(default)]
    pub reason: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// What `POST /v1/responses/compact` returns: one `compaction` item, then the
/// items it kept as they were (messages after the agent's last output, and
/// calls still waiting for a result).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CompactResponse {
    /// The compaction's id.
    pub id: String,
    /// Always `response.compaction`.
    pub object: String,
    /// When it was made, in Unix seconds.
    pub created_at: i64,
    /// The `compaction` item, then the kept items.
    pub output: Vec<Item>,
    /// What the summary cost.
    pub usage: Usage,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

tagged_enum! {
    untyped: None;
    /// One event of a streamed response: OpenAI's Responses streaming events,
    /// plus Rally's `rally:addressing.decided`.
    ///
    /// A `response.failed` or `error` event is not yielded: the stream
    /// returns it as an [`Error`](crate::Error) instead.
    pub enum ResponseStreamEvent {
        /// The response was accepted.
        Created(ResponseEvent) => "response.created",
        /// Rally decided who the newest message was for.
        AddressingDecided(AddressingDecided) => "rally:addressing.decided",
        /// The response is running.
        InProgress(ResponseEvent) => "response.in_progress",
        /// An output item started.
        OutputItemAdded(OutputItemEvent) => "response.output_item.added",
        /// A content part of a message started.
        ContentPartAdded(ContentPartEvent) => "response.content_part.added",
        /// More of a message's text.
        OutputTextDelta(OutputTextDelta) => "response.output_text.delta",
        /// A text part's whole text.
        OutputTextDone(OutputTextDone) => "response.output_text.done",
        /// A content part finished.
        ContentPartDone(ContentPartEvent) => "response.content_part.done",
        /// More of a function call's arguments.
        FunctionCallArgumentsDelta(FunctionCallArgumentsDelta) => "response.function_call_arguments.delta",
        /// A function call's whole arguments.
        FunctionCallArgumentsDone(FunctionCallArgumentsDone) => "response.function_call_arguments.done",
        /// An output item finished.
        OutputItemDone(OutputItemEvent) => "response.output_item.done",
        /// The response finished. The last event.
        Completed(ResponseEvent) => "response.completed",
        /// The response stopped early. The last event.
        Incomplete(ResponseEvent) => "response.incomplete",
    }
}

impl ResponseStreamEvent {
    /// Whether this event ends the response.
    pub fn is_terminal(&self) -> bool {
        matches!(self, Self::Completed(_) | Self::Incomplete(_))
    }
}

/// An event that carries the whole response.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ResponseEvent {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The response as it stands.
    pub response: Response,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Rally decided who the newest message was for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AddressingDecided {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The decision.
    pub addressing: AddressingResult,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// An output item started or finished.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OutputItemEvent {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The item's position in the output.
    pub output_index: u64,
    /// The item. A message that just started has no content yet.
    pub item: Item,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A content part of a message started or finished.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ContentPartEvent {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The message's id.
    pub item_id: String,
    /// The message's position in the output.
    pub output_index: u64,
    /// The part's position in the message.
    pub content_index: u64,
    /// The part.
    pub part: ContentPart,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// More of a message's text.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OutputTextDelta {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The message's id.
    pub item_id: String,
    /// The message's position in the output.
    pub output_index: u64,
    /// The part's position in the message.
    pub content_index: u64,
    /// The new text.
    pub delta: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A text part's whole text.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OutputTextDone {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The message's id.
    pub item_id: String,
    /// The message's position in the output.
    pub output_index: u64,
    /// The part's position in the message.
    pub content_index: u64,
    /// The whole text.
    pub text: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// More of a function call's arguments.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FunctionCallArgumentsDelta {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The call's item id.
    pub item_id: String,
    /// The call's position in the output.
    pub output_index: u64,
    /// The new arguments text.
    pub delta: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A function call's whole arguments.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FunctionCallArgumentsDone {
    /// The event's position in the stream.
    pub sequence_number: u64,
    /// The call's item id.
    pub item_id: String,
    /// The call's position in the output.
    pub output_index: u64,
    /// The arguments, as a JSON string.
    pub arguments: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
