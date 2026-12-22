from __future__ import annotations

from rally.types import (
    CodeCall,
    EventList,
    FunctionCall,
    ItemDoneEvent,
    Message,
    NoReply,
    RequiresActionEvent,
    Response,
    SessionStatusEvent,
    SessionUpdated,
    TurnCreatedEvent,
    UnknownItem,
    UnknownSessionEvent,
)


def message(text: str) -> dict[str, object]:
    return {
        "type": "message",
        "role": "assistant",
        "content": [{"type": "output_text", "text": text, "annotations": []}],
    }


def test_output_text_joins_the_text_of_every_message() -> None:
    response = Response(
        {
            "output": [
                message("Hello, "),
                {"type": "function_call", "call_id": "c", "name": "f", "arguments": "{}"},
                {"type": "message", "role": "assistant", "content": [{"type": "reasoning_text", "text": "hidden"}]},
                message("Maya."),
            ]
        }
    )

    assert response.output_text == "Hello, Maya."


def test_items_are_built_by_their_type_and_unknown_types_are_kept() -> None:
    response = Response(
        {
            "output": [
                {"type": "rally:no_reply", "id": "nr_1", "reason": "people"},
                {"type": "function_call", "call_id": "c", "name": "f", "arguments": "{}", "on_behalf_of": "p_a"},
                {"type": "reasoning", "id": "rs_1", "summary": []},
                {"role": "user", "content": "untyped"},
            ]
        }
    )

    kinds = [type(item).__name__ for item in response.output]
    assert kinds == ["NoReply", "FunctionCall", "UnknownItem", "Message"]
    no_reply, call, reasoning, untyped = response.output
    assert isinstance(no_reply, NoReply)
    assert no_reply.reason == "people"
    assert isinstance(call, FunctionCall)
    assert call.on_behalf_of == "p_a"
    assert isinstance(reasoning, UnknownItem)
    assert reasoning.to_dict() == {
        "type": "reasoning",
        "id": "rs_1",
        "summary": [],
    }
    assert isinstance(untyped, Message)
    assert untyped.content == "untyped"


def test_a_field_this_client_does_not_declare_is_kept() -> None:
    response = Response({"id": "resp_1", "service_tier": "flex", "brand_new": {"x": 1}})

    assert response.brand_new == {"x": 1}  # type: ignore[attr-defined]
    assert response.to_dict() == {"id": "resp_1", "service_tier": "flex", "brand_new": {"x": 1}}


def test_a_declared_field_the_server_left_out_reads_as_none() -> None:
    response = Response({"id": "resp_1"})

    assert (response.usage, response.addressing, response.error) == (None, None, None)


def test_session_events_are_built_by_type() -> None:
    page = EventList(
        {
            "object": "list",
            "data": [
                {"type": "session.item.done", "sequence": 1, "item": {"type": "rally:no_reply", "reason": "people"}},
                {"type": "session.requires_action", "sequence": 2, "call_ids": [{"call_id": "c1", "expires_at": 9}]},
                {"type": "session.idle", "sequence": 3},
                {"type": "session.something_new", "sequence": 4, "detail": "kept"},
            ],
            "last_sequence": 4,
            "has_more": False,
        }
    )

    done, waiting, idle, unknown = page
    assert isinstance(done, ItemDoneEvent)
    assert isinstance(done.item, NoReply)
    assert isinstance(waiting, RequiresActionEvent)
    assert waiting.call_ids[0].call_id == "c1"
    assert isinstance(idle, SessionStatusEvent)
    assert idle.status == "idle"
    assert isinstance(unknown, UnknownSessionEvent)
    assert unknown.detail == "kept"  # type: ignore[attr-defined]
    assert len(page) == 4


def test_an_updated_session_reads_the_events_the_update_stored() -> None:
    updated = SessionUpdated(
        {
            "id": "s",
            "object": "session",
            "status": "in_progress",
            "budget": {"limit": 3, "used": 1},
            "events": [{"type": "session.turn.created", "sequence": 4, "turn_id": "t1"}],
        }
    )

    assert (updated.id, updated.status) == ("s", "in_progress")
    assert updated.budget is not None
    assert updated.budget.limit == 3
    [created] = updated.events
    assert isinstance(created, TurnCreatedEvent)
    assert created.turn_id == "t1"


def test_models_compare_by_content() -> None:
    assert Response({"id": "a"}) == Response({"id": "a"})
    assert Response({"id": "a"}) != Response({"id": "b"})


def test_a_code_call_reads_whether_its_program_failed() -> None:
    response = Response(
        {
            "output": [
                {"type": "rally:code_call", "id": "code_1", "call_id": "c1", "status": "completed", "is_error": True}
            ]
        }
    )

    (call,) = response.output
    assert isinstance(call, CodeCall)
    assert call.is_error is True
