from __future__ import annotations

import httpx
import pytest

from rally import Rally
from rally.types import ClientEventParam, FunctionCall

from .conftest import Recorder, json_answer, sse_answer

SESSION = {"id": "sess_1", "object": "session"}


def test_a_response_request_carries_only_what_the_caller_wrote() -> None:
    recorder = Recorder(json_answer({"id": "resp_1", "output": []}))

    recorder.client().responses.create(model="m", input="hello")

    sent = recorder.requests[0]
    assert (sent.method, str(sent.url)) == ("POST", "https://rally.test/v1/responses")
    assert recorder.body() == {"model": "m", "input": "hello"}
    assert sent.headers["accept"] == "application/json"
    assert sent.headers["content-type"] == "application/json"


def test_an_explicit_none_is_sent_as_null() -> None:
    recorder = Recorder(json_answer({"id": "resp_1"}))

    recorder.client().sessions.update("sess_1", budget=None)

    assert recorder.body() == {"budget": None}


def test_extra_body_and_unknown_keys_pass_through() -> None:
    recorder = Recorder(json_answer({"id": "resp_1"}))

    recorder.client().responses.create(model="m", extra_body={"provider": {"order": ["a"]}}, **{"verbosity": "low"})  # type: ignore[call-overload]

    assert recorder.body() == {"model": "m", "verbosity": "low", "provider": {"order": ["a"]}}


def test_an_output_item_sent_back_as_input_goes_as_rally_sent_it() -> None:
    recorder = Recorder(json_answer({"id": "resp_1"}))
    call = FunctionCall(
        {"type": "function_call", "call_id": "call_1", "name": "f", "arguments": "{}", "on_behalf_of": "p_a", "x": 1}
    )

    recorder.client().responses.create(
        model="m",
        input=[call, {"type": "function_call_output", "call_id": "call_1", "output": "ok"}],
    )

    assert recorder.body()["input"] == [
        {"type": "function_call", "call_id": "call_1", "name": "f", "arguments": "{}", "on_behalf_of": "p_a", "x": 1},
        {"type": "function_call_output", "call_id": "call_1", "output": "ok"},
    ]


def test_ids_in_paths_are_percent_encoded() -> None:
    recorder = Recorder(json_answer({"id": "p"}))

    recorder.client().sessions.participants.put("sess/1", "p a?x", name="Ann")

    assert recorder.requests[0].url.raw_path == b"/v1/sessions/sess%2F1/participants/p%20a%3Fx"
    assert recorder.body() == {"name": "Ann"}


def test_an_empty_id_is_refused_before_any_request() -> None:
    recorder = Recorder(json_answer(SESSION))

    with pytest.raises(ValueError, match="session_id must be a non-empty string"):
        recorder.client().sessions.retrieve("")
    assert recorder.requests == []


def test_listing_events_sends_only_the_given_query() -> None:
    recorder = Recorder(json_answer({"object": "list", "data": [], "last_sequence": 0, "has_more": False}))
    client = recorder.client()

    client.sessions.events.list("sess_1")
    client.sessions.events.list("sess_1", after=0, limit=5)

    assert [str(request.url) for request in recorder.requests] == [
        "https://rally.test/v1/sessions/sess_1/events",
        "https://rally.test/v1/sessions/sess_1/events?after=0&limit=5",
    ]


def test_a_streamed_event_post_asks_for_server_sent_events_and_sends_no_stream_field() -> None:
    recorder = Recorder(sse_answer(""))
    events: list[ClientEventParam] = [{"type": "session.input.message", "content": "hi"}]

    with recorder.client().sessions.events.create("sess_1", events=events, stream=True) as stream:
        assert list(stream) == []

    assert recorder.requests[0].headers["accept"] == "text/event-stream"
    assert recorder.body() == {"events": [{"type": "session.input.message", "content": "hi"}]}


def test_events_get_client_ids_only_when_retries_are_on() -> None:
    recorder = Recorder(json_answer({"object": "list", "data": []}))
    events: list[ClientEventParam] = [
        {"type": "session.input.message", "content": "hi"},
        {"type": "session.input.message", "content": "again", "id": "mine"},
    ]

    recorder.client().sessions.events.create("sess_1", events=events)
    recorder.client(max_retries=2).sessions.events.create("sess_1", events=events)

    without, with_retries = recorder.body(0)["events"], recorder.body(1)["events"]
    assert without == [
        {"type": "session.input.message", "content": "hi"},
        {"type": "session.input.message", "content": "again", "id": "mine"},
    ]
    assert len(with_retries[0]["id"]) == 36
    assert with_retries[1]["id"] == "mine"
    assert "id" not in events[0]


def test_default_headers_go_with_every_call_and_replace_the_clients_own() -> None:
    recorder = Recorder(json_answer({"id": "sess_1"}))

    recorder.client(default_headers={"X-Trace": "t1", "user-agent": "my-app/2"}).sessions.retrieve("sess_1")

    sent = recorder.requests[0].headers
    assert (sent["x-trace"], sent.get_list("user-agent")) == ("t1", ["my-app/2"])


def test_with_options_changes_one_call_and_leaves_the_client_as_it_was() -> None:
    def unavailable_once(request: httpx.Request) -> httpx.Response:
        if len(recorder.requests) == 1:
            return httpx.Response(503, json={"error": {"code": "unavailable", "message": "Try later."}})
        return httpx.Response(200, json={"id": "sess_1"})

    recorder = Recorder(unavailable_once)
    client = recorder.client(default_headers={"X-App": "a"})

    client.with_options(max_retries=1, default_headers={"X-Trace": "t1"}).sessions.retrieve("sess_1")
    client.sessions.retrieve("sess_1")

    assert [(request.headers.get("x-app"), request.headers.get("x-trace")) for request in recorder.requests] == [
        ("a", "t1"),
        ("a", "t1"),
        ("a", None),
    ]
    assert client.max_retries == 0


def test_closing_a_with_options_copy_leaves_the_connections_open() -> None:
    client = Rally(api_key="rk_unit", base_url="https://rally.test")

    client.with_options(timeout=5.0).close()

    assert not client._http.is_closed
    client.close()
