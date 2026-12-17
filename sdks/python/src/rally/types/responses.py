"""The stateless shape: a response, a compaction, and the events of a streamed response."""

from __future__ import annotations

from typing import Any, Literal

from .._models import RallyModel
from .items import AddressingResult, ContentPart, Item, Message, Tool, Usage

__all__ = [
    "CompactionResponse",
    "IncompleteDetails",
    "Response",
    "ResponseAddressingDecidedEvent",
    "ResponseCompletedEvent",
    "ResponseContentPartAddedEvent",
    "ResponseContentPartDoneEvent",
    "ResponseCreatedEvent",
    "ResponseError",
    "ResponseFunctionCallArgumentsDeltaEvent",
    "ResponseFunctionCallArgumentsDoneEvent",
    "ResponseInProgressEvent",
    "ResponseIncompleteEvent",
    "ResponseOutputItemAddedEvent",
    "ResponseOutputItemDoneEvent",
    "ResponseOutputTextDeltaEvent",
    "ResponseOutputTextDoneEvent",
    "ResponseStreamEvent",
    "UnknownResponseEvent",
]


class ResponseError(RallyModel):
    code: str
    message: str


class IncompleteDetails(RallyModel):
    reason: str


class Response(RallyModel):
    """An Open Responses response object, with Rally's ``addressing`` and cost in ``usage``."""

    id: str
    object: str
    created_at: int
    completed_at: int | None
    model: str
    status: str
    error: ResponseError | None
    incomplete_details: IncompleteDetails | None
    instructions: str | None
    output: list[Item]
    tools: list[Tool]
    tool_choice: Any
    parallel_tool_calls: bool | None
    temperature: float | None
    top_p: float | None
    max_output_tokens: int | None
    reasoning: dict[str, Any] | None
    text: dict[str, Any] | None
    metadata: dict[str, Any] | None
    addressing: AddressingResult | None
    usage: Usage | None

    @property
    def output_text(self) -> str:
        """The text of every ``output_text`` part of the output's messages, joined."""
        return "".join(
            part.text or ""
            for item in self.output or []
            if isinstance(item, Message) and isinstance(item.content, list)
            for part in item.content
            if part.type == "output_text"
        )


class CompactionResponse(RallyModel):
    """A compacted transcript: one ``compaction`` item, then the turns it kept unchanged."""

    id: str
    object: str
    created_at: int
    output: list[Item]
    usage: Usage | None


class _StreamEvent(RallyModel):
    sequence_number: int


class ResponseCreatedEvent(_StreamEvent):
    type: Literal["response.created"]
    response: Response


class ResponseInProgressEvent(_StreamEvent):
    type: Literal["response.in_progress"]
    response: Response


class ResponseCompletedEvent(_StreamEvent):
    type: Literal["response.completed"]
    response: Response


class ResponseIncompleteEvent(_StreamEvent):
    type: Literal["response.incomplete"]
    response: Response


class ResponseAddressingDecidedEvent(_StreamEvent):
    """``rally:addressing.decided``: whom the newest message was for, sent before any output."""

    type: Literal["rally:addressing.decided"]
    addressing: AddressingResult


class ResponseOutputItemAddedEvent(_StreamEvent):
    type: Literal["response.output_item.added"]
    output_index: int
    item: Item


class ResponseOutputItemDoneEvent(_StreamEvent):
    type: Literal["response.output_item.done"]
    output_index: int
    item: Item


class ResponseContentPartAddedEvent(_StreamEvent):
    type: Literal["response.content_part.added"]
    item_id: str
    output_index: int
    content_index: int
    part: ContentPart


class ResponseContentPartDoneEvent(_StreamEvent):
    type: Literal["response.content_part.done"]
    item_id: str
    output_index: int
    content_index: int
    part: ContentPart


class ResponseOutputTextDeltaEvent(_StreamEvent):
    type: Literal["response.output_text.delta"]
    item_id: str
    output_index: int
    content_index: int
    delta: str


class ResponseOutputTextDoneEvent(_StreamEvent):
    type: Literal["response.output_text.done"]
    item_id: str
    output_index: int
    content_index: int
    text: str


class ResponseFunctionCallArgumentsDeltaEvent(_StreamEvent):
    type: Literal["response.function_call_arguments.delta"]
    item_id: str
    output_index: int
    delta: str


class ResponseFunctionCallArgumentsDoneEvent(_StreamEvent):
    type: Literal["response.function_call_arguments.done"]
    item_id: str
    output_index: int
    arguments: str


class UnknownResponseEvent(RallyModel):
    """A stream event of a type this client does not know. Every field is kept."""

    type: str
    sequence_number: int | None


ResponseStreamEvent = (
    ResponseCreatedEvent
    | ResponseInProgressEvent
    | ResponseAddressingDecidedEvent
    | ResponseOutputItemAddedEvent
    | ResponseContentPartAddedEvent
    | ResponseOutputTextDeltaEvent
    | ResponseOutputTextDoneEvent
    | ResponseContentPartDoneEvent
    | ResponseFunctionCallArgumentsDeltaEvent
    | ResponseFunctionCallArgumentsDoneEvent
    | ResponseOutputItemDoneEvent
    | ResponseCompletedEvent
    | ResponseIncompleteEvent
    | UnknownResponseEvent
)
"""An event of a streamed response. ``response.failed`` and ``error`` are raised as :class:`rally.RallyError`."""
