//! Transcript items: what a request's `input` holds, what a response's
//! `output` holds, and what a session's events carry. One type serves all
//! three, so an output item can be sent back as input unchanged.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::macros::{nullable, string_enum, tagged_enum};

tagged_enum! {
    untyped: Some("message");
    /// One transcript item, tagged by its `type`.
    pub enum Item {
        /// A message from a person, the developer, or the agent.
        Message(Message) => "message",
        /// A function call the agent made, for the developer to run.
        FunctionCall(FunctionCall) => "function_call",
        /// The developer's result for a function call.
        FunctionCallOutput(FunctionCallOutput) => "function_call_output",
        /// An MCP tool call Rally made during a session turn.
        McpCall(McpCall) => "mcp_call",
        /// A summary of earlier items, from compaction.
        Compaction(Compaction) => "compaction",
        /// Rally's note that the agent did not answer, and why.
        NoReply(NoReply) => "rally:no_reply",
        /// A tool call Rally refused, naming who may make it.
        RefusedCall(RefusedCall) => "rally:refused_call",
        /// A Code Mode program the agent ran.
        CodeCall(CodeCall) => "rally:code_call",
    }
}

macro_rules! item_from {
    ($($variant:ident),*) => {
        $(
            impl From<$variant> for Item {
                fn from(item: $variant) -> Self {
                    Self::$variant(item)
                }
            }
        )*
    };
}

item_from!(
    Message,
    FunctionCall,
    FunctionCallOutput,
    McpCall,
    Compaction,
    NoReply,
    RefusedCall,
    CodeCall
);

/// What a request's `input` takes: one string, or a list of items.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Input {
    /// One user message, as text.
    Text(String),
    /// A transcript.
    Items(Vec<Item>),
}

impl From<&str> for Input {
    fn from(text: &str) -> Self {
        Self::Text(text.to_owned())
    }
}

impl From<String> for Input {
    fn from(text: String) -> Self {
        Self::Text(text)
    }
}

impl From<Vec<Item>> for Input {
    fn from(items: Vec<Item>) -> Self {
        Self::Items(items)
    }
}

string_enum! {
    /// Who wrote a message.
    pub enum Role {
        /// A person. On a request with participants, `author` says which one.
        User => "user",
        /// The agent.
        Assistant => "assistant",
        /// The developer, above the people.
        Developer => "developer",
        /// The system.
        System => "system",
    }
}

/// A message's content: text, or a list of parts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum MessageContent {
    /// Plain text.
    Text(String),
    /// Content parts.
    Parts(Vec<ContentPart>),
}

impl From<&str> for MessageContent {
    fn from(text: &str) -> Self {
        Self::Text(text.to_owned())
    }
}

impl From<String> for MessageContent {
    fn from(text: String) -> Self {
        Self::Text(text)
    }
}

impl From<Vec<ContentPart>> for MessageContent {
    fn from(parts: Vec<ContentPart>) -> Self {
        Self::Parts(parts)
    }
}

tagged_enum! {
    untyped: None;
    /// One part of a message's content.
    pub enum ContentPart {
        /// Text a person or the developer wrote.
        InputText(InputText) => "input_text",
        /// Text the agent wrote.
        OutputText(OutputText) => "output_text",
    }
}

/// Text a person or the developer wrote.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct InputText {
    /// The text.
    pub text: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Text the agent wrote.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct OutputText {
    /// The text.
    pub text: String,
    /// Citations and other annotations, as the model gave them.
    #[serde(default)]
    pub annotations: Vec<Value>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A message from a person, the developer, or the agent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Message {
    /// The item's id. Rally assigns one to the messages it stores and returns.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Who wrote it.
    pub role: Role,
    /// What it says.
    pub content: MessageContent,
    /// The participant who wrote a user message, on a request with participants.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    /// `in_progress` while it streams, then `completed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Message {
    /// A message with a role and content.
    pub fn new(role: Role, content: impl Into<MessageContent>) -> Self {
        Self {
            id: None,
            role,
            content: content.into(),
            author: None,
            status: None,
            extra: Map::new(),
        }
    }

    /// A user message.
    pub fn user(content: impl Into<MessageContent>) -> Self {
        Self::new(Role::User, content)
    }

    /// An assistant message, as text.
    pub fn assistant(text: impl Into<String>) -> Self {
        Self::new(
            Role::Assistant,
            MessageContent::Parts(vec![ContentPart::OutputText(OutputText {
                text: text.into(),
                ..OutputText::default()
            })]),
        )
    }

    /// A developer message.
    pub fn developer(content: impl Into<MessageContent>) -> Self {
        Self::new(Role::Developer, content)
    }

    /// Sets the participant who wrote the message.
    pub fn with_author(mut self, participant_id: impl Into<String>) -> Self {
        self.author = Some(participant_id.into());
        self
    }

    /// The message's text: plain content as is, or its text parts joined.
    pub fn text(&self) -> String {
        match &self.content {
            MessageContent::Text(text) => text.clone(),
            MessageContent::Parts(parts) => parts
                .iter()
                .filter_map(|part| match part {
                    ContentPart::InputText(part) => Some(part.text.as_str()),
                    ContentPart::OutputText(part) => Some(part.text.as_str()),
                    ContentPart::Other(_) => None,
                })
                .collect(),
        }
    }
}

/// A function call the agent made, for the developer to run.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct FunctionCall {
    /// The item's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The id the result must answer.
    pub call_id: String,
    /// The tool's name.
    pub name: String,
    /// The arguments, as a JSON string.
    pub arguments: String,
    /// The call's status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// The participant the call acts for, on a request with participants.
    /// `Some(None)` is a call that acts for no one. Send it back as Rally
    /// returned it: a continued multi-person turn needs it, `null` included.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "nullable")]
    pub on_behalf_of: Option<Option<String>>,
    /// The Code Mode call this call was made from, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A tool's output: text, or a list of content parts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ToolOutput {
    /// Text.
    Text(String),
    /// Content parts.
    Parts(Vec<Map<String, Value>>),
}

impl From<&str> for ToolOutput {
    fn from(text: &str) -> Self {
        Self::Text(text.to_owned())
    }
}

impl From<String> for ToolOutput {
    fn from(text: String) -> Self {
        Self::Text(text)
    }
}

/// The developer's result for a function call.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FunctionCallOutput {
    /// The item's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The `call_id` of the call this answers.
    pub call_id: String,
    /// The result.
    pub output: ToolOutput,
    /// Whether the result is an error. Rally sets it on results posted with `is_error`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
    /// The Code Mode call the answered call was made from, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl FunctionCallOutput {
    /// The result for a call.
    pub fn new(call_id: impl Into<String>, output: impl Into<ToolOutput>) -> Self {
        Self {
            id: None,
            call_id: call_id.into(),
            output: output.into(),
            is_error: None,
            parent_id: None,
            extra: Map::new(),
        }
    }
}

/// An MCP tool call Rally made during a session turn, with the token of the
/// participant it acted for or the agent's shared one.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct McpCall {
    /// The item's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The model's id for the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    /// The server's label.
    pub server_label: String,
    /// The tool's name on its server.
    pub name: String,
    /// The arguments, as a JSON string.
    pub arguments: String,
    /// The participant the call acted for; `None` for no one.
    #[serde(default)]
    pub on_behalf_of: Option<String>,
    /// Whose token the call used: `participant` or `shared`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
    /// The tool's output, when it succeeded.
    #[serde(default)]
    pub output: Option<String>,
    /// The error, when it failed.
    #[serde(default)]
    pub error: Option<String>,
    /// The Code Mode call this call was made from, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A summary of earlier items, from compaction. Send it back as the first
/// item of the next request's input.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Compaction {
    /// The item's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The summary, opaque to the client.
    pub encrypted_content: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

string_enum! {
    /// Why the agent did not answer.
    pub enum NoReplyReason {
        /// The addressing model decided the message was for the people.
        People => "people",
        /// The addressing model could not tell.
        Unclear => "unclear",
        /// The message or the mode said not to answer.
        Forced => "forced",
        /// The session's budget is spent.
        BudgetReached => "budget_reached",
        /// The account has no credit left.
        InsufficientCredits => "insufficient_credits",
    }
}

/// Rally's note that the agent did not answer, and why.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NoReply {
    /// The item's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Why.
    pub reason: NoReplyReason,
    /// In a session, the message this answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A tool call Rally refused. The tool is not hidden: `message` names who may
/// use it, so that person can ask.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RefusedCall {
    /// The item's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The model's id for the call.
    pub call_id: String,
    /// The tool's name.
    pub name: String,
    /// The arguments, as a JSON string.
    pub arguments: String,
    /// The participant the turn acted for; `None` for no one.
    #[serde(default)]
    pub on_behalf_of: Option<String>,
    /// Why, such as `tool_belongs_to_another_participant`.
    pub code: String,
    /// Why, in words, naming the tool's owner.
    pub message: String,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A Code Mode program the agent ran.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CodeCall {
    /// The item's id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The model's id for the call.
    pub call_id: String,
    /// `in_progress` while it waits on function results, then `completed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// The program.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// What it returned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// Whether it failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
    /// The participant the program acted for; `None` for no one.
    #[serde(default)]
    pub on_behalf_of: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
