"""A streamed function call and addressing, in the order Rally sends them."""

from __future__ import annotations

import json

from rally.types import (
    FunctionCall,
    ResponseCompletedEvent,
    ResponseCreatedEvent,
    ResponseFunctionCallArgumentsDeltaEvent,
    ResponseFunctionCallArgumentsDoneEvent,
    ResponseOutputItemAddedEvent,
    ResponseStreamEvent,
)

from .conftest import Recorder, sse_answer

ADDRESSING = {"decision": "agent", "source": "model", "model": "test/addressing"}
CALL = {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "get_weather"}
ARGUMENTS = '{"city":"Paris"}'

STARTED = {"id": "r", "output": [], "addressing": ADDRESSING}

FRAMES: list[dict[str, object]] = [
    {"type": "response.created", "sequence_number": 0, "response": STARTED},
    {"type": "response.in_progress", "sequence_number": 1, "response": STARTED},
    {
        "type": "response.output_item.added",
        "sequence_number": 2,
        "output_index": 0,
        "item": {**CALL, "arguments": "", "status": "in_progress"},
    },
    {
        "type": "response.function_call_arguments.delta",
        "sequence_number": 3,
        "item_id": "fc_1",
        "output_index": 0,
        "delta": '{"city":',
    },
    {
        "type": "response.function_call_arguments.delta",
        "sequence_number": 4,
        "item_id": "fc_1",
        "output_index": 0,
        "delta": '"Paris"}',
    },
    {
        "type": "response.function_call_arguments.done",
        "sequence_number": 5,
        "item_id": "fc_1",
        "output_index": 0,
        "arguments": ARGUMENTS,
    },
    {
        "type": "response.output_item.done",
        "sequence_number": 6,
        "output_index": 0,
        "item": {**CALL, "arguments": ARGUMENTS, "status": "completed"},
    },
    {
        "type": "response.completed",
        "sequence_number": 7,
        "response": {
            "id": "r",
            "output": [{**CALL, "arguments": ARGUMENTS, "status": "completed"}],
            "addressing": ADDRESSING,
        },
    },
]


def _events() -> list[ResponseStreamEvent]:
    text = "".join(f"event: {frame['type']}\ndata: {json.dumps(frame)}\n\n" for frame in FRAMES)
    with Recorder(sse_answer(text)).client().responses.create(model="m", stream=True) as stream:
        return list(stream)


def test_a_streamed_function_call_decodes_in_order_with_the_added_item_empty_and_the_arguments_in_the_deltas() -> None:
    events = _events()

    assert [event.type for event in events] == [
        "response.created",
        "response.in_progress",
        "response.output_item.added",
        "response.function_call_arguments.delta",
        "response.function_call_arguments.delta",
        "response.function_call_arguments.done",
        "response.output_item.done",
        "response.completed",
    ]
    added = events[2]
    assert isinstance(added, ResponseOutputItemAddedEvent)
    assert isinstance(added.item, FunctionCall)
    assert (added.item.call_id, added.item.arguments) == ("call_1", "")
    deltas = [event.delta for event in events if isinstance(event, ResponseFunctionCallArgumentsDeltaEvent)]
    assert deltas == ['{"city":', '"Paris"}']
    done = [event.arguments for event in events if isinstance(event, ResponseFunctionCallArgumentsDoneEvent)]
    assert done == [ARGUMENTS]
    final = events[-1]
    assert isinstance(final, ResponseCompletedEvent)
    assert [item.arguments for item in final.response.output if isinstance(item, FunctionCall)] == [ARGUMENTS]


def test_addressing_is_read_from_the_created_and_the_final_response() -> None:
    events = _events()
    created, final = events[0], events[-1]

    assert isinstance(created, ResponseCreatedEvent)
    assert isinstance(final, ResponseCompletedEvent)
    assert created.response.addressing is not None
    assert final.response.addressing is not None
    assert created.response.addressing.to_dict() == ADDRESSING
    assert final.response.addressing.to_dict() == ADDRESSING
