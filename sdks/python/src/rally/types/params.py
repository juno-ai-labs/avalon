"""Request shapes, as TypedDicts.

A key left out is not sent: the server owns every default. Fields Rally
passes through to the model and does not name here can still be sent: at
runtime any extra key goes through unchanged, and ``extra_body`` on each
method adds fields without a type checker objecting.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Literal, TypedDict

from .items import Item

__all__ = [
    "AddressingParam",
    "AgentParam",
    "BudgetParam",
    "CancelEventParam",
    "ClientEventParam",
    "CodeToolParam",
    "CompactParams",
    "CompactionParam",
    "ContentPartParam",
    "FunctionCallOutputParam",
    "FunctionCallParam",
    "FunctionToolParam",
    "InputItemParam",
    "InputMessageEventParam",
    "McpToolParam",
    "MessageParam",
    "ParticipantParam",
    "ParticipantPutParams",
    "RespondEventParam",
    "ResponseCreateParams",
    "SessionCreateParams",
    "SessionUpdateParams",
    "ToolParam",
    "ToolResultEventParam",
]

AddressingMode = Literal["auto", "always", "never"]


class _FunctionToolRequired(TypedDict):
    type: Literal["function"]
    name: str


class FunctionToolParam(_FunctionToolRequired, total=False):
    """A tool the developer runs. Rally hands its calls back."""

    description: str
    parameters: Mapping[str, object]
    strict: bool


class _McpToolRequired(TypedDict):
    type: Literal["mcp"]
    server_label: str
    server_url: str


class McpToolParam(_McpToolRequired, total=False):
    """An MCP server Rally calls.

    ``authorization`` is the owner's token. Rally stores it encrypted and never returns it.
    """

    authorization: str
    headers: Mapping[str, str]
    allowed_tools: Sequence[str] | Mapping[str, Sequence[str]]
    require_approval: object


class CodeToolParam(TypedDict):
    """Code Mode: the agent writes a program that calls the session's tools. Needs a Workers deployment."""

    type: Literal["rally:code"]


ToolParam = FunctionToolParam | McpToolParam | CodeToolParam


class _ParticipantRequired(TypedDict):
    id: str
    name: str


class ParticipantParam(_ParticipantRequired, total=False):
    """A person in the conversation. Tools listed here are theirs: only their turns may use them."""

    instructions: str
    tools: Sequence[ToolParam]
    metadata: Mapping[str, object]


class AddressingParam(TypedDict, total=False):
    """How Rally decides whether a message is for the agent."""

    mode: AddressingMode
    model: str
    agent_name: str


class _ContentPartRequired(TypedDict):
    type: str


class ContentPartParam(_ContentPartRequired, total=False):
    text: str
    image_url: str
    file_id: str
    filename: str
    file_data: str
    detail: str


class _MessageRequired(TypedDict):
    role: Literal["user", "assistant", "system", "developer"]
    content: str | Sequence[ContentPartParam]


class MessageParam(_MessageRequired, total=False):
    """A message. ``author`` names the participant who wrote a user message."""

    type: Literal["message"]
    id: str
    author: str
    status: str


class _FunctionCallRequired(TypedDict):
    type: Literal["function_call"]
    call_id: str
    name: str
    arguments: str


class FunctionCallParam(_FunctionCallRequired, total=False):
    id: str
    status: str
    on_behalf_of: str | None


class _FunctionCallOutputRequired(TypedDict):
    type: Literal["function_call_output"]
    call_id: str
    output: str | Sequence[Mapping[str, object]]


class FunctionCallOutputParam(_FunctionCallOutputRequired, total=False):
    id: str


class _CompactionRequired(TypedDict):
    type: Literal["compaction"]
    encrypted_content: str


class CompactionParam(_CompactionRequired, total=False):
    id: str


InputItemParam = MessageParam | FunctionCallParam | FunctionCallOutputParam | CompactionParam | Item
"""An input item: a dict, or an item from an earlier response's ``output`` sent back as it is."""


class _ModelSettings(TypedDict, total=False):
    """Settings Rally passes through to the model."""

    temperature: float
    top_p: float
    max_output_tokens: int
    max_tool_calls: int
    tool_choice: str | Mapping[str, object]
    parallel_tool_calls: bool
    reasoning: Mapping[str, object]
    text: Mapping[str, object]
    top_logprobs: int
    presence_penalty: float
    frequency_penalty: float
    truncation: str
    service_tier: str
    metadata: Mapping[str, str]
    prompt_cache_key: str
    safety_identifier: str
    include: Sequence[str]


class _ResponseCreateRequired(TypedDict):
    model: str


class ResponseCreateParams(_ResponseCreateRequired, _ModelSettings, total=False):
    """``POST /v1/responses``."""

    input: str | Sequence[InputItemParam]
    instructions: str | None
    participants: Sequence[ParticipantParam]
    addressing: AddressingParam
    tools: Sequence[FunctionToolParam]


class _CompactRequired(TypedDict):
    model: str


class CompactParams(_CompactRequired, total=False):
    """``POST /v1/responses/compact``."""

    input: str | Sequence[InputItemParam]
    instructions: str | None
    participants: Sequence[ParticipantParam]
    prompt_cache_key: str


class _AgentRequired(TypedDict):
    model: str


class AgentParam(_AgentRequired, _ModelSettings, total=False):
    """The session's agent. Its tools are shared: any participant's turn may use them."""

    instructions: str
    tools: Sequence[ToolParam]
    addressing: AddressingParam


class BudgetParam(TypedDict):
    """A spending limit, in the unit of ``usage.cost``. A session that reaches it stops replying."""

    limit: float


class _SessionCreateRequired(TypedDict):
    agent: AgentParam


class SessionCreateParams(_SessionCreateRequired, total=False):
    """``POST /v1/sessions``."""

    participants: Sequence[ParticipantParam]
    items: Sequence[InputItemParam]
    budget: BudgetParam
    metadata: Mapping[str, object]


class SessionUpdateParams(TypedDict, total=False):
    """``POST /v1/sessions/{session_id}``. ``budget=None`` removes the budget."""

    agent: AgentParam
    budget: BudgetParam | None
    metadata: Mapping[str, object]


class _ParticipantPutRequired(TypedDict):
    name: str


class ParticipantPutParams(_ParticipantPutRequired, total=False):
    """``PUT /v1/sessions/{session_id}/participants/{participant_id}``."""

    instructions: str
    tools: Sequence[ToolParam]
    metadata: Mapping[str, object]


class _InputMessageEventRequired(TypedDict):
    type: Literal["session.input.message"]
    content: str | Sequence[ContentPartParam]


class InputMessageEventParam(_InputMessageEventRequired, total=False):
    """A message from a participant (``author``), or from the system without one."""

    id: str
    author: str
    reply: AddressingMode
    delivery: Literal["queue", "steer"]


class _ToolResultEventRequired(TypedDict):
    type: Literal["session.input.tool_result"]
    call_id: str
    output: str | Sequence[Mapping[str, object]]


class ToolResultEventParam(_ToolResultEventRequired, total=False):
    """The result of a function call the turn handed back."""

    id: str
    is_error: bool


class _RespondEventRequired(TypedDict):
    type: Literal["session.input.respond"]


class RespondEventParam(_RespondEventRequired, total=False):
    """Asks the agent to reply to a message (the newest by default)."""

    id: str
    message_id: str


class _CancelEventRequired(TypedDict):
    type: Literal["session.input.cancel"]


class CancelEventParam(_CancelEventRequired, total=False):
    """Cancels a turn (the running one by default)."""

    id: str
    turn_id: str


ClientEventParam = InputMessageEventParam | ToolResultEventParam | RespondEventParam | CancelEventParam
"""An event a developer posts. ``id`` is a client event id the server stores once."""
