from __future__ import annotations

import httpx
import pytest

import rally
from rally import RallyError
from rally.types import SessionErrorEvent

from .conftest import Recorder, json_answer, sse_answer

INVALID = {
    "error": {
        "type": "invalid_request_error",
        "code": "invalid_field",
        "param": "participants[0].id",
        "message": "participants[0].id: appears twice in the roster.",
    }
}


def test_an_error_body_becomes_a_rally_error_with_every_field() -> None:
    client = Recorder(json_answer(INVALID, status=400)).client()

    with pytest.raises(RallyError) as raised:
        client.responses.create(model="m")

    error = raised.value
    assert (error.status, error.type, error.code, error.param) == (
        400,
        "invalid_request_error",
        "invalid_field",
        "participants[0].id",
    )
    assert str(error) == "400 invalid_field: participants[0].id: appears twice in the roster."


def test_an_answer_without_an_error_body_still_carries_its_status() -> None:
    client = Recorder(lambda request: httpx.Response(502, text="<html>Bad gateway</html>")).client()

    with pytest.raises(RallyError) as raised:
        client.sessions.retrieve("sess_1")

    assert (raised.value.status, raised.value.code) == (502, None)
    assert raised.value.message == "Rally answered 502 Bad Gateway without an error body."


def test_a_failed_streamed_request_raises_before_any_event() -> None:
    client = Recorder(json_answer({"error": {"type": "authentication_error", "code": "unauthorized"}}, 401)).client()

    with pytest.raises(RallyError) as raised:
        client.responses.create(model="m", stream=True)

    assert (raised.value.status, raised.value.code, raised.value.message) == (
        401,
        "unauthorized",
        "Rally answered 401.",
    )


def test_the_api_key_never_appears_in_an_error() -> None:
    key = "rk_live_do_not_print"

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    recorder = Recorder(json_answer({"error": {"message": "nope"}}, 401))
    with pytest.raises(RallyError) as unauthorized:
        recorder.client(api_key=key).responses.create(model="m")
    offline = Recorder(refuse).client(api_key=key)
    with pytest.raises(RallyError) as unreachable:
        offline.responses.create(model="m")

    for error in (unauthorized.value, unreachable.value):
        assert key not in str(error)
        assert key not in repr(error)
    assert recorder.requests[0].headers["authorization"] == f"Bearer {key}"


def test_a_transport_failure_that_quotes_the_key_is_masked() -> None:
    key = "rk_live_do_not_print"

    def echo(request: httpx.Request) -> httpx.Response:
        raise httpx.ProxyError(f"proxy refused header {request.headers['authorization']!r}", request=request)

    with pytest.raises(RallyError) as raised:
        Recorder(echo).client(api_key=key).sessions.retrieve("sess_1")

    assert raised.value.message == "The connection to Rally failed: ProxyError: proxy refused header 'Bearer ********'"


def test_an_event_without_a_type_takes_it_from_the_event_name() -> None:
    body = (
        'event: response.created\ndata: {"sequence_number":0,"response":{"id":"r"}}\n\n'
        'event: response.completed\ndata: {"sequence_number":1,"response":{"id":"r","status":"completed"}}\n\n'
    )

    events = list(Recorder(sse_answer(body)).client().responses.create(model="m", stream=True))

    assert [(type(event).__name__, event.type) for event in events] == [
        ("ResponseCreatedEvent", "response.created"),
        ("ResponseCompletedEvent", "response.completed"),
    ]


def test_a_transport_failure_has_no_status_and_keeps_its_cause() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    with pytest.raises(RallyError) as raised:
        Recorder(refuse).client().sessions.retrieve("sess_1")

    assert raised.value.status is None
    assert raised.value.message == "The connection to Rally failed: ConnectError: connection refused"
    assert isinstance(raised.value.__cause__, httpx.ConnectError)


def test_a_streamed_response_failed_event_raises_its_error() -> None:
    body = (
        'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"r"}}\n\n'
        "event: response.failed\n"
        'data: {"type":"response.failed","sequence_number":1,'
        '"response":{"id":"r","status":"failed",'
        '"error":{"code":"upstream_error","message":"The upstream failed."}}}\n\n'
    )
    seen: list[str] = []

    with pytest.raises(RallyError) as raised:  # noqa: PT012 - the events before the failure are read first
        for event in Recorder(sse_answer(body)).client().responses.create(model="m", stream=True):
            seen.append(event.type or "")

    assert seen == ["response.created"]
    assert (raised.value.status, raised.value.code, raised.value.message) == (
        None,
        "upstream_error",
        "The upstream failed.",
    )


def test_a_response_stream_that_ends_before_its_final_event_raises() -> None:
    body = 'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"r"}}\n\n'
    stream = Recorder(sse_answer(body)).client().responses.create(model="m", stream=True)

    with pytest.raises(rally.StreamError, match=r"^The stream ended before the response completed\.$"):
        list(stream)


def test_a_streamed_session_error_event_raises_its_code() -> None:
    body = (
        'event: session.item.done\ndata: {"type":"session.item.done","sequence":1,"item":{"type":"message"}}\n\n'
        'event: error\ndata: {"type":"error","error":{"code":"turn_failed","message":"The turn failed."}}\n\n'
    )
    stream = Recorder(sse_answer(body)).client().sessions.events.create("sess_1", events=[], stream=True)

    assert type(next(stream)).__name__ == "ItemDoneEvent"
    with pytest.raises(RallyError) as raised:
        next(stream)
    assert (raised.value.code, raised.value.message) == ("turn_failed", "The turn failed.")


def test_an_event_whose_data_is_not_json_raises() -> None:
    stream = (
        Recorder(sse_answer("event: response.created\ndata: {not json\n\n"))
        .client()
        .responses.create(model="m", stream=True)
    )

    with pytest.raises(RallyError, match=r"^Rally sent a 'response\.created' event whose data is not JSON\.$"):
        list(stream)


async def test_the_async_stream_raises_the_same_failure() -> None:
    body = 'event: error\ndata: {"type":"error","error":{"code":"internal_error","message":"Rally failed."}}\n\n'
    client = Recorder(sse_answer(body)).async_client()

    stream = await client.sessions.events.create("sess_1", events=[], stream=True)
    with pytest.raises(RallyError) as raised:  # noqa: PT012 - the stream is read inside its context
        async with stream:
            async for _ in stream:
                pass

    assert (raised.value.code, raised.value.message) == ("internal_error", "Rally failed.")


def test_a_streamed_request_answered_with_json_raises_instead_of_an_empty_stream() -> None:
    recorder = Recorder(json_answer({"object": "list", "data": []}))

    with pytest.raises(RallyError) as raised:
        recorder.client().sessions.events.create("sess_1", events=[], stream=True)

    assert (raised.value.status, raised.value.message) == (
        200,
        "Rally answered 200 with application/json instead of an event stream.",
    )


async def test_the_async_client_refuses_a_stream_that_is_not_an_event_stream() -> None:
    recorder = Recorder(json_answer({"id": "resp_1"}))

    with pytest.raises(RallyError) as raised:
        await recorder.async_client().responses.create(model="m", stream=True)

    assert raised.value.message == "Rally answered 200 with application/json instead of an event stream."


def test_a_session_stream_cut_off_inside_an_event_raises_after_the_events_before_it() -> None:
    body = 'event: session.idle\ndata: {"type":"session.idle","sequence":1}\n\nevent: session.item.done\ndata: {"ty'
    stream = Recorder(sse_answer(body)).client().sessions.events.create("sess_1", events=[], stream=True)
    seen: list[str] = []

    with pytest.raises(RallyError, match=r"^The stream ended in the middle of an event\.$"):  # noqa: PT012
        for event in stream:
            seen.append(event.type)

    assert seen == ["session.idle"]


def test_an_error_in_a_non_streamed_event_post_is_a_typed_event() -> None:
    answer = {
        "object": "list",
        "data": [{"type": "error", "error": {"code": "internal_error", "message": "Rally failed."}}],
    }

    (event,) = Recorder(json_answer(answer)).client().sessions.events.create("sess_1", events=[])

    assert isinstance(event, SessionErrorEvent)
    assert (event.error.code, event.error.message) == ("internal_error", "Rally failed.")


@pytest.mark.parametrize(
    ("status", "kind"),
    [
        (400, "BadRequestError"),
        (401, "AuthenticationError"),
        (402, "PaymentRequiredError"),
        (403, "PermissionDeniedError"),
        (404, "NotFoundError"),
        (409, "ConflictError"),
        (422, "UnprocessableEntityError"),
        (429, "RateLimitError"),
        (418, "APIStatusError"),
        (500, "InternalServerError"),
        (503, "InternalServerError"),
    ],
)
def test_an_answer_outside_2xx_raises_the_class_for_its_status(status: int, kind: str) -> None:
    client = Recorder(json_answer({"error": {"code": "nope", "message": "No."}}, status=status)).client()

    with pytest.raises(rally.APIStatusError) as raised:
        client.sessions.retrieve("sess_1")

    assert (type(raised.value).__name__, raised.value.status, raised.value.code) == (kind, status, "nope")
    assert repr(raised.value) == f"{kind}(status={status}, type=None, code='nope', param=None, message='No.')"


def test_a_missing_session_is_caught_by_its_own_except_clause() -> None:
    client = Recorder(
        json_answer({"error": {"code": "session_not_found", "message": "No such session."}}, 404)
    ).client()

    try:
        client.sessions.retrieve("sess_gone")
    except rally.NotFoundError as error:
        caught = f"not found: {error.code}"
    except rally.APIStatusError:
        caught = "another status"

    assert caught == "not found: session_not_found"


def test_a_refused_connection_is_a_connection_error_and_not_a_timeout() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    with pytest.raises(rally.APIConnectionError) as raised:
        Recorder(refuse).client().sessions.retrieve("sess_1")

    assert type(raised.value) is rally.APIConnectionError


def test_a_timeout_is_a_timeout_error_and_a_connection_error() -> None:
    def stall(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    with pytest.raises(rally.APIConnectionError) as raised:
        Recorder(stall).client(timeout=2.0).sessions.retrieve("sess_1")

    assert type(raised.value) is rally.APITimeoutError
    assert raised.value.message == "Rally did not answer within 2 seconds."


def test_the_http_clients_own_timeout_is_a_timeout_error_when_the_client_sets_none() -> None:
    def stall(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    with pytest.raises(rally.APIConnectionError) as raised:
        Recorder(stall).client().sessions.retrieve("sess_1")

    assert type(raised.value) is rally.APITimeoutError
    assert raised.value.message == "The connection to Rally timed out: ReadTimeout: timed out"


def test_a_failure_inside_a_stream_is_a_stream_error() -> None:
    failed = 'event: error\ndata: {"type":"error","error":{"code":"turn_failed","message":"The turn failed."}}\n\n'
    cut = 'event: session.item.done\ndata: {"ty'
    kinds = []
    for body in (failed, cut):
        stream = Recorder(sse_answer(body)).client().sessions.events.create("sess_1", events=[], stream=True)
        with pytest.raises(RallyError) as raised:
            list(stream)
        kinds.append((type(raised.value).__name__, raised.value.code))

    assert kinds == [("StreamError", "turn_failed"), ("StreamError", None)]


def test_a_client_with_no_base_url_raises_the_base_error() -> None:
    with pytest.raises(RallyError) as raised:
        rally.Rally(api_key="rk_unit")

    assert type(raised.value) is RallyError
