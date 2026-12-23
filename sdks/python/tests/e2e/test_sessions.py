"""The stateful shape against the real server: behaviors 7 to 10 of docs/sdks.md."""

from __future__ import annotations

import json

import pytest

from rally import AsyncRally, Rally, RallyError
from rally.types import (
    EventList,
    FunctionCall,
    ItemAddedEvent,
    ItemDoneEvent,
    McpCall,
    Message,
    ParticipantJoinedEvent,
    ParticipantLeftEvent,
    RequiresActionEvent,
    Session,
    SessionEvent,
    SessionStatusEvent,
    TurnCompletedEvent,
    TurnOutputTextDeltaEvent,
)

from .conftest import RallyServer

pytestmark = pytest.mark.e2e

TOKEN = "tok_ann_private"


def assistant_texts(events: EventList | list[SessionEvent]) -> list[str]:
    return [
        part.text or ""
        for event in events
        if isinstance(event, ItemDoneEvent) and isinstance(event.item, Message) and event.item.role == "assistant"
        for part in event.item.content
        if not isinstance(part, str)
    ]


def two_person_session(client: Rally, server: RallyServer) -> Session:
    return client.sessions.create(
        agent={"model": "test/model", "tools": [{"type": "function", "name": "lookup"}]},
        participants=[
            {
                "id": "p_ann",
                "name": "Ann",
                "tools": [
                    {"type": "mcp", "server_label": "calc", "server_url": server.mcp_url, "authorization": TOKEN}
                ],
            },
            {"id": "p_bo", "name": "Bo"},
        ],
        metadata={"room": "planning"},
    )


def test_a_session_is_created_read_updated_joined_left_and_deleted(client: Rally, server: RallyServer) -> None:
    created = two_person_session(client, server)
    assert (created.status, created.metadata, created.budget) == ("idle", {"room": "planning"}, None)
    assert [participant.id for participant in created.participants] == ["p_ann", "p_bo"]

    assert client.sessions.retrieve(created.id) == created

    updated = client.sessions.update(created.id, metadata={"room": "launch"}, budget={"limit": 5})
    assert updated.metadata == {"room": "launch"}
    assert updated.budget is not None
    assert updated.budget.limit == 5
    assert updated.events == []

    joined = client.sessions.participants.put(created.id, "p_cy", name="Cy", instructions="Cy runs the launch.")
    assert (joined.id, joined.name, joined.instructions) == ("p_cy", "Cy", "Cy runs the launch.")
    assert [type(event) for event in joined.events] == [ParticipantJoinedEvent]
    roster = client.sessions.retrieve(created.id).participants
    assert [participant.name for participant in roster] == ["Ann", "Bo", "Cy"]

    left = client.sessions.participants.delete(created.id, "p_cy")
    assert left.deleted is True
    assert [type(event) for event in left.events] == [ParticipantLeftEvent]

    deleted = client.sessions.delete(created.id)
    assert (deleted.id, deleted.deleted) == (created.id, True)
    with pytest.raises(RallyError) as raised:
        client.sessions.retrieve(created.id)
    assert (raised.value.status, raised.value.code) == (404, "session_not_found")


def test_a_participants_mcp_tool_runs_with_their_token(client: Rally, server: RallyServer) -> None:
    session = two_person_session(client, server)

    added = client.sessions.events.create(
        session.id,
        events=[{"type": "session.input.message", "author": "p_ann", "content": 'call add {"a":2,"b":3}'}],
    )
    whoami = client.sessions.events.create(
        session.id, events=[{"type": "session.input.message", "author": "p_ann", "content": "call whoami"}]
    )

    calls = [event.item for event in added if isinstance(event, ItemDoneEvent) and isinstance(event.item, McpCall)]
    assert [(call.name, call.on_behalf_of, call.credential, call.output) for call in calls] == [
        ("add", "p_ann", "participant", "5")
    ]
    assert assistant_texts(added) == ["Result: 5"]
    assert assistant_texts(whoami) == [f"Result: Bearer {TOKEN}"]
    assert TOKEN not in json.dumps(client.sessions.retrieve(session.id).to_dict())


def test_a_session_turn_hands_back_a_function_call_and_completes_with_its_result(
    client: Rally, server: RallyServer
) -> None:
    session = two_person_session(client, server)

    asked = client.sessions.events.create(
        session.id, events=[{"type": "session.input.message", "author": "p_bo", "content": 'call lookup {"q":"x"}'}]
    )

    calls = [event.item for event in asked if isinstance(event, ItemDoneEvent) and isinstance(event.item, FunctionCall)]
    waiting = [event for event in asked if isinstance(event, RequiresActionEvent)]
    assert [(call.name, call.on_behalf_of) for call in calls] == [("lookup", "p_bo")]
    assert [[pending.call_id for pending in event.call_ids] for event in waiting] == [[calls[0].call_id]]
    assert client.sessions.retrieve(session.id).status == "requires_action"

    answered = client.sessions.events.create(
        session.id, events=[{"type": "session.input.tool_result", "call_id": calls[0].call_id, "output": "42"}]
    )

    assert assistant_texts(answered) == ["Result: 42"]
    assert any(isinstance(event, TurnCompletedEvent) for event in answered)
    assert client.sessions.retrieve(session.id).status == "idle"


def test_session_events_stream_as_they_happen_and_list_after_a_sequence(client: Rally, server: RallyServer) -> None:
    session = two_person_session(client, server)

    with client.sessions.events.create(
        session.id,
        events=[{"type": "session.input.message", "author": "p_bo", "content": "hello there", "reply": "always"}],
        stream=True,
    ) as stream:
        streamed = list(stream)

    kinds = [type(event).__name__ for event in streamed]
    assert kinds[0] == "ItemDoneEvent"
    assert kinds.index("ItemAddedEvent") < kinds.index("TurnOutputTextDeltaEvent")
    assert kinds[-2:] == ["TurnCompletedEvent", "SessionStatusEvent"]
    deltas = "".join(event.delta for event in streamed if isinstance(event, TurnOutputTextDeltaEvent))
    [reply] = assistant_texts(streamed)
    assert deltas == reply
    assert reply.startswith("Echo: hello there")
    assert [event.id for event in streamed if isinstance(event, ItemAddedEvent)] == [None]

    stored = [event for event in streamed if event.sequence is not None]
    after = stored[0].sequence
    assert after is not None
    page = client.sessions.events.list(session.id, after=after, limit=2)
    rest = client.sessions.events.list(session.id, after=page.last_sequence)

    assert [event.sequence for event in page] == [after + 1, after + 2]
    assert page.has_more is True
    assert [event.id for event in [*page, *rest]] == [event.id for event in stored[1:]]
    assert rest.has_more is False
    assert [event.id for event in page.auto_paging_iter()] == [event.id for event in stored[1:]]
    final = rest.data[-1]
    assert isinstance(final, SessionStatusEvent)
    assert final.status == "idle"


def test_an_unknown_author_raises_naming_the_field(client: Rally, server: RallyServer) -> None:
    session = two_person_session(client, server)

    with pytest.raises(RallyError) as raised:
        client.sessions.events.create(
            session.id, events=[{"type": "session.input.message", "author": "p_nobody", "content": "hi"}]
        )

    assert (raised.value.status, raised.value.code, raised.value.param) == (
        400,
        "unknown_participant",
        "events[0].author",
    )


async def test_the_async_client_streams_a_session_turn(async_client: AsyncRally, server: RallyServer) -> None:
    session = await async_client.sessions.create(
        agent={"model": "test/model"}, participants=[{"id": "p_ann", "name": "Ann"}]
    )

    deltas: list[str] = []
    async with await async_client.sessions.events.create(
        session.id, events=[{"type": "session.input.message", "author": "p_ann", "content": "async hello"}], stream=True
    ) as stream:
        async for event in stream:
            if isinstance(event, TurnOutputTextDeltaEvent):
                deltas.append(event.delta)

    assert "".join(deltas).startswith("Echo: async hello")
    assert (await async_client.sessions.retrieve(session.id)).status == "idle"
