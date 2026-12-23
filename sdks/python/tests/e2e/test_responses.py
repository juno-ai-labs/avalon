"""The stateless shape and errors against the real server: behaviors 1 to 6 and 11 of docs/sdks.md."""

from __future__ import annotations

import json

import pytest

from rally import AsyncRally, AuthenticationError, BadRequestError, Rally, RallyError
from rally.types import (
    Compaction,
    FunctionCall,
    FunctionToolParam,
    InputItemParam,
    NoReply,
    ParticipantParam,
    RefusedCall,
    ResponseCompletedEvent,
    ResponseOutputTextDeltaEvent,
)

from .conftest import RallyServer

pytestmark = pytest.mark.e2e

WEATHER: FunctionToolParam = {
    "type": "function",
    "name": "get_weather",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}},
}


def test_a_stateless_reply_reads_through_output_text(client: Rally) -> None:
    response = client.responses.create(model="test/model", input="hello there")

    assert response.status == "completed"
    assert response.output_text == "Echo: hello there"


def test_streamed_text_deltas_join_to_the_final_text(client: Rally) -> None:
    deltas: list[str] = []
    completed: list[ResponseCompletedEvent] = []

    with client.responses.create(model="test/model", input="stream this", stream=True) as stream:
        for event in stream:
            if isinstance(event, ResponseOutputTextDeltaEvent):
                deltas.append(event.delta)
            elif isinstance(event, ResponseCompletedEvent):
                completed.append(event)

    assert len(deltas) == 2
    assert "".join(deltas) == "Echo: stream this"
    assert [event.response.output_text for event in completed] == ["Echo: stream this"]


def test_a_function_call_is_handed_back_and_answered_with_its_output(client: Rally) -> None:
    asked: list[InputItemParam] = [{"role": "user", "content": 'call get_weather {"city":"Paris"}'}]

    first = client.responses.create(model="test/model", input=asked, tools=[WEATHER])

    [call] = first.output
    assert isinstance(call, FunctionCall)
    assert (call.name, json.loads(call.arguments)) == ("get_weather", {"city": "Paris"})

    second = client.responses.create(
        model="test/model",
        tools=[WEATHER],
        input=[*asked, call, {"type": "function_call_output", "call_id": call.call_id, "output": "sunny"}],
    )

    assert second.output_text == "Result: sunny"


ROOM: list[ParticipantParam] = [
    {"id": "p_ann", "name": "Ann", "tools": [{"type": "function", "name": "read_mail"}]},
    {"id": "p_bo", "name": "Bo"},
]


def test_a_message_among_people_gets_no_reply(client: Rally) -> None:
    response = client.responses.create(
        model="test/model",
        participants=ROOM,
        input=[{"role": "user", "author": "p_ann", "content": "Bo, lunch at noon? (people)"}],
    )

    [item] = response.output
    assert isinstance(item, NoReply)
    assert item.reason == "people"
    assert response.addressing is not None
    assert response.addressing.decision == "people"


def test_a_personal_tool_asked_for_by_someone_else_is_refused_naming_its_owner(client: Rally) -> None:
    response = client.responses.create(
        model="test/model",
        participants=ROOM,
        input=[{"role": "user", "author": "p_bo", "content": "call read_mail"}],
    )

    refused = [item for item in response.output if isinstance(item, RefusedCall)]
    assert len(refused) == 1
    assert (refused[0].name, refused[0].on_behalf_of, refused[0].code) == (
        "read_mail",
        "p_bo",
        "tool_belongs_to_another_participant",
    )
    assert "personal tool of Ann" in refused[0].message
    assert response.usage is not None
    assert response.usage.participant == "p_bo"


def test_compaction_returns_one_compaction_item(client: Rally) -> None:
    compacted = client.responses.compact(
        model="test/model",
        input=[
            {"role": "user", "content": "What is the capital of France?"},
            {"role": "assistant", "content": "Paris."},
        ],
    )

    assert compacted.object == "response.compaction"
    [item] = compacted.output
    assert isinstance(item, Compaction)
    assert item.encrypted_content != ""


def test_a_wrong_key_raises_with_status_401(server: RallyServer) -> None:
    with Rally(api_key="rk_wrong", base_url=server.url) as wrong, pytest.raises(RallyError) as raised:
        wrong.responses.create(model="test/model", input="hello")

    assert (raised.value.status, raised.value.type) == (401, "authentication_error")
    assert type(raised.value) is AuthenticationError
    assert "rk_wrong" not in str(raised.value)
    assert "rk_wrong" not in repr(raised.value)


def test_an_invalid_field_raises_naming_it_in_param(client: Rally) -> None:
    with pytest.raises(RallyError) as raised:
        client.responses.create(model="", input="hello")

    assert (raised.value.status, raised.value.code, raised.value.param) == (400, "invalid_field", "model")
    assert type(raised.value) is BadRequestError


async def test_the_async_client_replies_and_streams(async_client: AsyncRally) -> None:
    response = await async_client.responses.create(model="test/model", input="hi async")
    deltas: list[str] = []
    async with await async_client.responses.create(model="test/model", input="hi stream", stream=True) as stream:
        async for event in stream:
            if isinstance(event, ResponseOutputTextDeltaEvent):
                deltas.append(event.delta)

    assert response.output_text == "Echo: hi async"
    assert "".join(deltas) == "Echo: hi stream"
