"""A streamed stateless response among people, against the real server."""

from __future__ import annotations

import pytest

from rally import Rally
from rally.types import (
    FunctionCall,
    FunctionToolParam,
    ResponseCompletedEvent,
    ResponseCreatedEvent,
    ResponseFunctionCallArgumentsDeltaEvent,
    ResponseOutputItemAddedEvent,
    ResponseOutputItemDoneEvent,
    ResponseStreamEvent,
)

pytestmark = pytest.mark.e2e

WEATHER: FunctionToolParam = {
    "type": "function",
    "name": "get_weather",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}},
}


def test_a_streamed_response_carries_addressing_and_a_function_calls_arguments_once(client: Rally) -> None:
    events: list[ResponseStreamEvent] = []
    with client.responses.create(
        model="test/model",
        participants=[{"id": "p_ann", "name": "Ann"}, {"id": "p_bob", "name": "Bob"}],
        tools=[WEATHER],
        input=[{"role": "user", "author": "p_ann", "content": 'call get_weather {"city":"Paris"}'}],
        stream=True,
    ) as stream:
        events = list(stream)

    created, final = events[0], events[-1]
    assert isinstance(created, ResponseCreatedEvent)
    assert isinstance(final, ResponseCompletedEvent)
    for response in (created.response, final.response):
        assert response.addressing is not None
        assert (response.addressing.decision, response.addressing.source) == ("agent", "model")
    assert "rally:addressing.decided" not in [event.type for event in events]

    built = ""
    for event in events:
        if isinstance(event, ResponseOutputItemAddedEvent) and isinstance(event.item, FunctionCall):
            built = event.item.arguments
        elif isinstance(event, ResponseFunctionCallArgumentsDeltaEvent):
            built += event.delta
    done = [event.item for event in events if isinstance(event, ResponseOutputItemDoneEvent)]
    assert built == '{"city":"Paris"}'
    assert [item.arguments for item in done if isinstance(item, FunctionCall)] == ['{"city":"Paris"}']
