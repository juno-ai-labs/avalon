"""Items, tools and usage: the pieces both API shapes share."""

from __future__ import annotations

from typing import Any, Literal

from .._models import RallyModel

__all__ = [
    "AddressingResult",
    "CodeCall",
    "CodeTool",
    "Compaction",
    "ContentPart",
    "CostDetails",
    "FunctionCall",
    "FunctionCallOutput",
    "FunctionTool",
    "InputTokensDetails",
    "Item",
    "McpCall",
    "McpTool",
    "Message",
    "NoReply",
    "OutputTokensDetails",
    "RefusedCall",
    "Tool",
    "UnknownItem",
    "UnknownTool",
    "Usage",
]


class ContentPart(RallyModel):
    """One part of a message's content, such as ``output_text`` or ``input_text``."""

    type: str
    text: str | None
    annotations: list[Any] | None


class Message(RallyModel):
    """A message. A person's message in a session carries its ``author``, a participant id."""

    type: Literal["message"]
    id: str | None
    role: str
    status: str | None
    content: str | list[ContentPart]
    author: str | None
    delivery: str | None


class FunctionCall(RallyModel):
    """A function call handed to the developer to run.

    ``on_behalf_of`` is the participant the call acts for; send it back
    unchanged with the call when continuing a multi-person conversation.
    """

    type: Literal["function_call"]
    id: str | None
    call_id: str
    name: str
    arguments: str
    status: str | None
    on_behalf_of: str | None
    parent_id: str | None


class FunctionCallOutput(RallyModel):
    """The result of a function call."""

    type: Literal["function_call_output"]
    id: str | None
    call_id: str
    output: str | list[Any]
    is_error: bool | None
    parent_id: str | None


class McpCall(RallyModel):
    """A call Rally made to an MCP server, with the acting participant's token or the shared one."""

    type: Literal["mcp_call"]
    id: str
    call_id: str | None
    server_label: str
    name: str
    arguments: str
    on_behalf_of: str | None
    credential: str | None
    output: str | None
    error: str | None
    parent_id: str | None


class NoReply(RallyModel):
    """``rally:no_reply``: the agent stayed quiet, because the message was for the people or for another reason."""

    type: Literal["rally:no_reply"]
    id: str
    reason: str
    """``people``, ``unclear``, ``forced``, ``budget_reached`` or ``insufficient_credits``."""
    message_id: str | None


class RefusedCall(RallyModel):
    """``rally:refused_call``: a call the acting participant may not make.

    ``code`` says why, and ``message`` names the tool's owner so they can ask for it.
    """

    type: Literal["rally:refused_call"]
    id: str
    call_id: str
    name: str
    arguments: str
    on_behalf_of: str | None
    code: str
    message: str


class CodeCall(RallyModel):
    """``rally:code_call``: a Code Mode program the agent ran."""

    type: Literal["rally:code_call"]
    id: str
    call_id: str
    status: str
    code: str | None
    output: str | None
    is_error: bool | None
    on_behalf_of: str | None


class Compaction(RallyModel):
    """A compacted transcript. Send it back as an input item unchanged."""

    type: Literal["compaction"]
    id: str | None
    encrypted_content: str


class UnknownItem(RallyModel):
    """An item of a type this client does not know. Every field is kept."""

    type: str | None


Item = (
    Message | FunctionCall | FunctionCallOutput | McpCall | NoReply | RefusedCall | CodeCall | Compaction | UnknownItem
)
"""Any item in a response's output or a session's log. Narrow it with ``isinstance``."""


class FunctionTool(RallyModel):
    type: Literal["function"]
    name: str
    description: str | None
    parameters: dict[str, Any] | None
    strict: bool | None


class McpTool(RallyModel):
    """An MCP server. Rally never returns its token."""

    type: Literal["mcp"]
    server_label: str
    server_url: str
    allowed_tools: list[str] | dict[str, Any] | None


class CodeTool(RallyModel):
    type: Literal["rally:code"]


class UnknownTool(RallyModel):
    type: str


Tool = FunctionTool | McpTool | CodeTool | UnknownTool


class AddressingResult(RallyModel):
    """Whom a message was for, and how that was decided."""

    decision: str
    """``agent``, ``both``, ``people`` or ``unclear``."""
    source: str
    """``model``, ``forced`` or ``fallback``."""
    model: str | None


class InputTokensDetails(RallyModel):
    cached_tokens: int


class OutputTokensDetails(RallyModel):
    reasoning_tokens: int


class CostDetails(RallyModel):
    """What ``cost`` is made of, in the same unit."""

    upstream_inference_cost: float
    addressing_cost: float


class Usage(RallyModel):
    """Token counts, with Rally's cost beside them.

    ``cost`` is inference plus the addressing decision, in the unit the server
    reports; ``participant`` is who it is charged to in a multi-person request.
    """

    input_tokens: int
    input_tokens_details: InputTokensDetails | None
    output_tokens: int
    output_tokens_details: OutputTokensDetails | None
    total_tokens: int
    cost: float
    cost_details: CostDetails | None
    participant: str | None
