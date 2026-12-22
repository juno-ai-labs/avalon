from __future__ import annotations

import asyncio
import time
from collections.abc import Iterator

import httpx
import pytest

from rally import RallyError, _base

from .conftest import Recorder

SESSION = {"id": "sess_1", "object": "session", "status": "idle"}


def answers(*responses: httpx.Response) -> Iterator[httpx.Response]:
    yield from responses


def scripted(*responses: httpx.Response) -> Recorder:
    queue = answers(*responses)
    return Recorder(lambda request: next(queue))


def unavailable() -> httpx.Response:
    return httpx.Response(
        503, json={"error": {"code": "unavailable", "message": "Try later."}}, headers={"retry-after": "0"}
    )


def test_without_retries_a_failure_is_raised_after_one_attempt() -> None:
    recorder = scripted(unavailable(), httpx.Response(200, json=SESSION))

    with pytest.raises(RallyError) as raised:
        recorder.client().sessions.retrieve("sess_1")

    assert raised.value.status == 503
    assert len(recorder.requests) == 1


def test_with_retries_a_retryable_status_is_tried_again() -> None:
    recorder = scripted(
        unavailable(), httpx.Response(429, headers={"retry-after": "0"}), httpx.Response(200, json=SESSION)
    )

    session = recorder.client(max_retries=2).sessions.retrieve("sess_1")

    assert session.status == "idle"
    assert len(recorder.requests) == 3


def test_retries_stop_at_the_limit_and_raise_the_last_answer() -> None:
    recorder = scripted(unavailable(), unavailable(), unavailable())

    with pytest.raises(RallyError) as raised:
        recorder.client(max_retries=1).sessions.retrieve("sess_1")

    assert (raised.value.status, raised.value.code) == (503, "unavailable")
    assert len(recorder.requests) == 2


def test_a_client_error_is_not_retried() -> None:
    recorder = scripted(
        httpx.Response(400, json={"error": {"code": "invalid_field"}}), httpx.Response(200, json=SESSION)
    )

    with pytest.raises(RallyError):
        recorder.client(max_retries=3).sessions.retrieve("sess_1")

    assert len(recorder.requests) == 1


def test_creating_a_session_is_never_retried() -> None:
    recorder = scripted(unavailable(), httpx.Response(200, json=SESSION))

    with pytest.raises(RallyError):
        recorder.client(max_retries=3).sessions.create(agent={"model": "m"})

    assert len(recorder.requests) == 1


def test_a_connection_failure_is_retried_and_the_same_event_ids_are_sent_again() -> None:
    attempts: list[httpx.Request] = []

    def flaky(request: httpx.Request) -> httpx.Response:
        attempts.append(request)
        if len(attempts) == 1:
            raise httpx.ConnectError("connection reset", request=request)
        return httpx.Response(200, json={"object": "list", "data": []})

    recorder = Recorder(flaky)
    recorder.client(max_retries=1).sessions.events.create(
        "sess_1", events=[{"type": "session.input.message", "content": "hi"}]
    )

    first, second = recorder.body(0)["events"][0]["id"], recorder.body(1)["events"][0]["id"]
    assert first == second


async def test_the_async_client_retries_the_same_way() -> None:
    recorder = scripted(unavailable(), httpx.Response(200, json=SESSION))

    session = await recorder.async_client(max_retries=1).sessions.retrieve("sess_1")

    assert session.id == "sess_1"
    assert len(recorder.requests) == 2


def test_a_retry_waits_as_long_as_retry_after_asks(monkeypatch: pytest.MonkeyPatch) -> None:
    waits: list[float] = []
    monkeypatch.setattr(time, "sleep", waits.append)
    recorder = scripted(httpx.Response(503, headers={"retry-after": "1.5"}), httpx.Response(200, json=SESSION))

    recorder.client(max_retries=1).sessions.retrieve("sess_1")

    assert waits == [1.5]


async def test_the_async_client_waits_as_long_as_retry_after_asks(monkeypatch: pytest.MonkeyPatch) -> None:
    waits: list[float] = []

    async def record(delay: float) -> None:
        waits.append(delay)

    monkeypatch.setattr(asyncio, "sleep", record)
    recorder = scripted(httpx.Response(429, headers={"retry-after": "2"}), httpx.Response(200, json=SESSION))

    await recorder.async_client(max_retries=1).sessions.retrieve("sess_1")

    assert waits == [2.0]


def test_creating_a_session_is_not_retried_after_a_connection_failure() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection reset", request=request)

    recorder = Recorder(refuse)

    with pytest.raises(RallyError) as raised:
        recorder.client(max_retries=3).sessions.create(agent={"model": "m"})

    assert raised.value.message == "The connection to Rally failed: ConnectError: connection reset"
    assert len(recorder.requests) == 1


async def test_the_async_client_sends_the_same_event_ids_on_a_retry() -> None:
    def flaky(request: httpx.Request) -> httpx.Response:
        if len(recorder.requests) == 1:
            raise httpx.ConnectError("connection reset", request=request)
        return httpx.Response(200, json={"object": "list", "data": []})

    recorder = Recorder(flaky)
    await recorder.async_client(max_retries=1).sessions.events.create(
        "sess_1", events=[{"type": "session.input.message", "content": "hi"}]
    )

    first, second = recorder.body(0)["events"][0]["id"], recorder.body(1)["events"][0]["id"]
    assert len(recorder.requests) == 2
    assert isinstance(first, str)
    assert first == second


@pytest.mark.parametrize(
    ("delay", "waits"),
    [
        (None, [0.0, 0.0, 0.0, 0.0, 0.0]),
        ((0.5, 3.0), [0.25, 0.5, 1.0, 1.5, 1.5]),
        ((0.0, 3.0), [0.0, 0.0, 0.0, 0.0, 0.0]),
    ],
)
def test_the_backoff_doubles_its_ceiling_up_to_the_maximum(
    delay: tuple[float, float] | None, waits: list[float]
) -> None:
    assert [_base.backoff(attempt, delay, lambda: 0.5) for attempt in range(5)] == waits


def test_a_retry_without_retry_after_waits_for_the_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    waits: list[float] = []
    monkeypatch.setattr(time, "sleep", waits.append)
    monkeypatch.setattr(_base, "_jitter", lambda: 0.5)
    recorder = scripted(httpx.Response(503), httpx.Response(502), httpx.Response(200, json=SESSION))

    recorder.client(max_retries=2, retry_delay=(1.0, 10.0)).sessions.retrieve("sess_1")

    assert waits == [0.5, 1.0]


async def test_the_async_client_backs_off_after_a_connection_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    waits: list[float] = []

    async def record(delay: float) -> None:
        waits.append(delay)

    def refuse_once(request: httpx.Request) -> httpx.Response:
        if len(recorder.requests) == 1:
            raise httpx.ConnectError("connection refused", request=request)
        return httpx.Response(200, json=SESSION)

    monkeypatch.setattr(asyncio, "sleep", record)
    monkeypatch.setattr(_base, "_jitter", lambda: 0.25)
    recorder = Recorder(refuse_once)

    await recorder.async_client(max_retries=1, retry_delay=(2.0, 2.0)).sessions.retrieve("sess_1")

    assert waits == [0.5]


def test_retry_after_wins_over_the_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    waits: list[float] = []
    monkeypatch.setattr(time, "sleep", waits.append)
    recorder = scripted(httpx.Response(429, headers={"retry-after": "3"}), httpx.Response(200, json=SESSION))

    recorder.client(max_retries=1, retry_delay=(10.0, 10.0)).sessions.retrieve("sess_1")

    assert waits == [3.0]
