from __future__ import annotations

from typing import Any

import httpx
import pytest

from rally import NotFoundError
from rally.types import AsyncEventPage, EventPage

from .conftest import Recorder

# A log of five events, served two at a time unless the request asks otherwise.
LOG: list[dict[str, Any]] = [
    {"type": "session.idle", "sequence": sequence, "id": f"evt_{sequence}"} for sequence in range(1, 6)
]


def log(request: httpx.Request) -> httpx.Response:
    after = int(request.url.params.get("after", "0"))
    limit = int(request.url.params.get("limit", "2"))
    rest = [event for event in LOG if event["sequence"] > after]
    data = rest[:limit]
    return httpx.Response(
        200,
        json={
            "object": "list",
            "data": data,
            "last_sequence": data[-1]["sequence"] if data else after,
            "has_more": len(rest) > len(data),
        },
    )


def test_iterating_a_page_gives_only_its_own_events() -> None:
    recorder = Recorder(log)

    page = recorder.client().sessions.events.list("sess_1", limit=2)

    assert isinstance(page, EventPage)
    assert [event.sequence for event in page] == [1, 2]
    assert (page.has_more, page.last_sequence) == (True, 2)
    assert len(recorder.requests) == 1


def test_auto_paging_iter_reads_to_the_end_of_the_log_a_page_at_a_time() -> None:
    recorder = Recorder(log)

    events = recorder.client().sessions.events.list("sess_1", after=1, limit=2).auto_paging_iter()

    assert [event.sequence for event in events] == [2, 3, 4, 5]
    assert [str(request.url.query, "ascii") for request in recorder.requests] == [
        "after=1&limit=2",
        "after=3&limit=2",
    ]


def test_auto_paging_iter_fetches_a_page_only_when_the_loop_reaches_it() -> None:
    recorder = Recorder(log)
    events = recorder.client().sessions.events.list("sess_1", limit=2).auto_paging_iter()

    first = [next(events).sequence, next(events).sequence]

    assert first == [1, 2]
    assert len(recorder.requests) == 1
    assert next(events).sequence == 3
    assert len(recorder.requests) == 2


def test_next_page_after_the_last_page_is_empty_and_stays_at_its_sequence() -> None:
    recorder = Recorder(log)
    last = recorder.client().sessions.events.list("sess_1", after=3)

    following = last.next_page()

    assert (last.has_more, [event.sequence for event in last]) == (False, [4, 5])
    assert (following.data, following.last_sequence, following.has_more) == ([], 5, False)
    assert str(recorder.requests[-1].url.query, "ascii") == "after=5"


def test_a_page_from_with_options_keeps_those_options_for_the_pages_after_it() -> None:
    recorder = Recorder(log)
    client = recorder.client().with_options(default_headers={"X-Trace": "abc"})

    list(client.sessions.events.list("sess_1", limit=4).auto_paging_iter())

    assert [request.headers.get("x-trace") for request in recorder.requests] == ["abc", "abc"]


async def test_the_async_page_reads_to_the_end_with_async_for() -> None:
    recorder = Recorder(log)

    page = await recorder.async_client().sessions.events.list("sess_1", limit=3)
    sequences = [event.sequence async for event in page.auto_paging_iter()]

    assert isinstance(page, AsyncEventPage)
    assert sequences == [1, 2, 3, 4, 5]
    assert [str(request.url.query, "ascii") for request in recorder.requests] == ["limit=3", "after=3&limit=3"]


def test_auto_paging_iter_ends_on_an_empty_page_that_says_there_is_more() -> None:
    recorder = Recorder(log)

    events = list(recorder.client().sessions.events.list("sess_1", limit=0).auto_paging_iter())

    assert events == []
    assert [str(request.url.query, "ascii") for request in recorder.requests] == ["limit=0"]


async def test_the_async_page_ends_on_an_empty_page_that_says_there_is_more() -> None:
    recorder = Recorder(log)

    page = await recorder.async_client().sessions.events.list("sess_1", limit=0)
    events = [event async for event in page.auto_paging_iter()]

    assert events == []
    assert len(recorder.requests) == 1


def test_auto_paging_iter_raises_a_later_pages_failure_after_the_events_before_it() -> None:
    def gone_after_the_first_page(request: httpx.Request) -> httpx.Response:
        if "after" in request.url.params:
            return httpx.Response(404, json={"error": {"code": "session_not_found", "message": "No such session."}})
        return log(request)

    events = Recorder(gone_after_the_first_page).client().sessions.events.list("sess_1").auto_paging_iter()
    seen: list[int | None] = []

    with pytest.raises(NotFoundError) as raised:  # noqa: PT012 - the events before the failure are read first
        for event in events:
            seen.append(event.sequence)

    assert seen == [1, 2]
    assert (raised.value.status, raised.value.code) == (404, "session_not_found")
