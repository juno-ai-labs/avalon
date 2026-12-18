//! Shapes shared by the stateless and the session routes: participants,
//! addressing, tools and usage.

use std::collections::BTreeMap;
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::macros::{string_enum, tagged_enum};

string_enum! {
    /// How Rally decides whether a message is for the agent.
    pub enum AddressingMode {
        /// One addressing model call decides, per message. The default with two or more participants.
        Auto => "auto",
        /// Every message is for the agent. The default with fewer than two participants.
        Always => "always",
        /// No message is for the agent; each is answered with `rally:no_reply`.
        Never => "never",
    }
}

string_enum! {
    /// Who a message was for, as Rally decided it.
    pub enum AddressingDecision {
        /// The agent.
        Agent => "agent",
        /// The agent and the people.
        Both => "both",
        /// The people only.
        People => "people",
        /// The addressing model could not tell.
        Unclear => "unclear",
    }
}

string_enum! {
    /// How an addressing decision was reached.
    pub enum AddressingSource {
        /// The addressing model decided.
        Model => "model",
        /// The mode decided without a model call.
        Forced => "forced",
        /// The model call failed and Rally fell back.
        Fallback => "fallback",
    }
}

/// How Rally decides whether a message is for the agent (`addressing` on a
/// request or on a session's agent).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Addressing {
    /// `auto`, `always` or `never`. Left out, the server chooses by the number of participants.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<AddressingMode>,
    /// The model that makes `auto` decisions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The name people call the agent by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_name: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The addressing decision Rally made for a message.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AddressingResult {
    /// Who the message was for.
    pub decision: AddressingDecision,
    /// How the decision was reached.
    pub source: AddressingSource,
    /// The model that decided, when one did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A person in the conversation, with the tools that are theirs.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Participant {
    /// The id messages name as their `author`.
    pub id: String,
    /// The name the agent and the other people know them by.
    pub name: String,
    /// Instructions that apply when the agent acts for this person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    /// Personal tools: only this person's turns may use them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<Tool>>,
    /// The developer's own data about this person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Participant {
    /// A participant with an id and a name.
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            ..Self::default()
        }
    }

    /// Sets the participant's personal tools.
    pub fn with_tools(mut self, tools: impl IntoIterator<Item = Tool>) -> Self {
        self.tools = Some(tools.into_iter().collect());
        self
    }

    /// Sets the instructions that apply when the agent acts for this person.
    pub fn with_instructions(mut self, instructions: impl Into<String>) -> Self {
        self.instructions = Some(instructions.into());
        self
    }
}

tagged_enum! {
    untyped: None;
    /// A tool: a function the developer runs, an MCP server Rally calls, or
    /// Code Mode.
    pub enum Tool {
        /// A function tool. Rally hands its calls back to the developer.
        Function(FunctionTool) => "function",
        /// An MCP server Rally calls during a session turn, with its owner's token.
        Mcp(McpTool) => "mcp",
        /// Code Mode: the model writes a program that calls the other tools.
        /// Only where the deployment has a Worker Loader.
        Code(CodeTool) => "rally:code",
    }
}

impl From<FunctionTool> for Tool {
    fn from(tool: FunctionTool) -> Self {
        Self::Function(tool)
    }
}

impl From<McpTool> for Tool {
    fn from(tool: McpTool) -> Self {
        Self::Mcp(tool)
    }
}

impl From<CodeTool> for Tool {
    fn from(tool: CodeTool) -> Self {
        Self::Code(tool)
    }
}

/// A function the developer runs. Rally returns its calls as `function_call`
/// items and waits for a `function_call_output`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct FunctionTool {
    /// The name the model calls it by.
    pub name: String,
    /// What it does, for the model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// A JSON Schema for its arguments.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parameters: Option<Value>,
    /// Whether the model must follow the schema exactly.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strict: Option<bool>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl FunctionTool {
    /// A function tool with a name.
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            ..Self::default()
        }
    }

    /// Sets what the tool does, for the model.
    pub fn with_description(mut self, description: impl Into<String>) -> Self {
        self.description = Some(description.into());
        self
    }

    /// Sets the JSON Schema of the tool's arguments.
    pub fn with_parameters(mut self, parameters: Value) -> Self {
        self.parameters = Some(parameters);
        self
    }
}

/// Which of an MCP server's tools the model sees.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AllowedTools {
    /// The tool names, as a list.
    Names(Vec<String>),
    /// The tool names, as a filter object.
    Filter {
        /// The tool names.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_names: Option<Vec<String>>,
        /// Fields this version of the library does not name.
        #[serde(flatten)]
        extra: Map<String, Value>,
    },
}

/// An MCP server Rally calls during a session turn.
///
/// `authorization` and `headers` are write-only: Rally encrypts them and never
/// returns them, and this type's `Debug` output shows neither.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct McpTool {
    /// The server's label, which prefixes its tool names.
    pub server_label: String,
    /// The server's URL.
    pub server_url: String,
    /// The owner's token, sent as `Authorization: Bearer <token>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization: Option<String>,
    /// Other headers to send, stored encrypted like the token.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headers: Option<BTreeMap<String, String>>,
    /// Which of the server's tools the model sees. Left out, all of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_tools: Option<AllowedTools>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl McpTool {
    /// An MCP server with a label and a URL.
    pub fn new(server_label: impl Into<String>, server_url: impl Into<String>) -> Self {
        Self {
            server_label: server_label.into(),
            server_url: server_url.into(),
            ..Self::default()
        }
    }

    /// Sets the owner's token.
    pub fn with_authorization(mut self, token: impl Into<String>) -> Self {
        self.authorization = Some(token.into());
        self
    }

    /// Sets which of the server's tools the model sees.
    pub fn with_allowed_tools<I, S>(mut self, names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.allowed_tools = Some(AllowedTools::Names(
            names.into_iter().map(Into::into).collect(),
        ));
        self
    }
}

impl fmt::Debug for McpTool {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpTool")
            .field("server_label", &self.server_label)
            .field("server_url", &self.server_url)
            .field(
                "authorization",
                &self.authorization.as_ref().map(|_| Redacted),
            )
            .field(
                "headers",
                &self.headers.as_ref().map(|headers| {
                    headers
                        .keys()
                        .map(|name| (name, Redacted))
                        .collect::<BTreeMap<_, _>>()
                }),
            )
            .field("allowed_tools", &self.allowed_tools)
            .field("extra", &self.extra)
            .finish()
    }
}

/// Stands in for a secret in `Debug` output.
pub(crate) struct Redacted;

impl fmt::Debug for Redacted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[redacted]")
    }
}

/// Code Mode (`rally:code`). It has no settings of its own.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CodeTool {
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Token counts and cost, in the Open Responses shape with Rally's cost beside it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    /// Tokens the model read.
    pub input_tokens: u64,
    /// The cached share of the input.
    #[serde(default)]
    pub input_tokens_details: InputTokensDetails,
    /// Tokens the model wrote.
    pub output_tokens: u64,
    /// The reasoning share of the output.
    #[serde(default)]
    pub output_tokens_details: OutputTokensDetails,
    /// Input and output together.
    pub total_tokens: u64,
    /// The whole cost, inference and addressing, in the unit the deployment
    /// bills in.
    pub cost: f64,
    /// The cost by what incurred it.
    #[serde(default)]
    pub cost_details: CostDetails,
    /// The participant the turn acted for, on a request with participants.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub participant: Option<String>,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The cached share of the input.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct InputTokensDetails {
    /// Input tokens read from the provider's cache.
    #[serde(default)]
    pub cached_tokens: u64,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The reasoning share of the output.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct OutputTokensDetails {
    /// Output tokens spent on reasoning.
    #[serde(default)]
    pub reasoning_tokens: u64,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The cost by what incurred it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CostDetails {
    /// What the upstream charged for inference.
    #[serde(default)]
    pub upstream_inference_cost: f64,
    /// What the addressing decision cost.
    #[serde(default)]
    pub addressing_cost: f64,
    /// Fields this version of the library does not name.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
