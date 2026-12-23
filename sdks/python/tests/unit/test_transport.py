from __future__ import annotations

from collections.abc import AsyncIterator, Iterator

import httpx
import pytest

from rally import APIConnectionError, AsyncRally, Rally, RallyError, StreamError

from .conftest import Recorder

CREATED = b'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"r"}}\n\n'


class _CutOff(httpx.SyncByteStream):
    """A body that sends one event and then loses the connection."""

    def __iter__(self) -> Iterator[bytes]:
        yield CREATED
        raise httpx.RemoteProtocolError("peer closed connection without sending complete message body")


class _AsyncCutOff(httpx.AsyncByteStream):
    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield CREATED
        raise httpx.RemoteProtocolError("peer closed connection without sending complete message body")


def cut_off(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=_CutOff())


def async_cut_off(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=_AsyncCutOff())


def not_gzip(request: httpx.Request) -> httpx.Response:
    headers = {"content-encoding": "gzip", "content-type": "application/json"}
    return httpx.Response(200, headers=headers, content=b'{"id":"sess_1"}')


CUT_OFF_MESSAGE = (
    "The connection to Rally failed: RemoteProtocolError: peer closed connection without sending complete message body"
)


def test_a_connection_lost_mid_stream_raises_a_rally_error_after_the_events_before_it() -> None:
    seen: list[str] = []

    with pytest.raises(RallyError) as raised:  # noqa: PT012 - the events before the failure are read first
        for event in Recorder(cut_off).client().responses.create(model="m", stream=True):
            seen.append(event.type or "")

    assert seen == ["response.created"]
    assert type(raised.value) is APIConnectionError
    assert (raised.value.status, raised.value.message) == (None, CUT_OFF_MESSAGE)
    assert isinstance(raised.value.__cause__, httpx.RemoteProtocolError)


async def test_the_async_stream_raises_a_rally_error_when_the_connection_is_lost() -> None:
    stream = await Recorder(async_cut_off).async_client().responses.create(model="m", stream=True)
    seen: list[str] = []

    with pytest.raises(RallyError) as raised:  # noqa: PT012 - the events before the failure are read first
        async for event in stream:
            seen.append(event.type or "")

    assert seen == ["response.created"]
    assert (type(raised.value), raised.value.message) == (APIConnectionError, CUT_OFF_MESSAGE)


async def test_an_async_response_stream_that_ends_before_its_final_event_raises() -> None:
    def created_only(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=CREATED)

    stream = await Recorder(created_only).async_client().responses.create(model="m", stream=True)
    seen: list[str] = []

    with pytest.raises(StreamError, match=r"^The stream ended before the response completed\.$"):  # noqa: PT012
        async for event in stream:
            seen.append(event.type or "")

    assert seen == ["response.created"]


def test_a_body_that_cannot_be_decoded_raises_a_rally_error() -> None:
    with pytest.raises(RallyError) as raised:
        Recorder(not_gzip).client().sessions.retrieve("sess_1")

    assert raised.value.message.startswith("The connection to Rally failed: DecodingError: ")
    assert isinstance(raised.value.__cause__, httpx.DecodingError)


class _NotGzip(httpx.SyncByteStream):
    def __iter__(self) -> Iterator[bytes]:
        yield CREATED


def test_a_streamed_body_that_cannot_be_decoded_raises_a_rally_error() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        headers = {"content-encoding": "gzip", "content-type": "text/event-stream"}
        return httpx.Response(200, headers=headers, stream=_NotGzip())

    stream = Recorder(answer).client().responses.create(model="m", stream=True)

    with pytest.raises(RallyError) as raised:
        list(stream)

    assert isinstance(raised.value.__cause__, httpx.DecodingError)


async def test_the_async_client_raises_a_rally_error_for_a_body_that_cannot_be_decoded() -> None:
    with pytest.raises(RallyError) as raised:
        await Recorder(not_gzip).async_client().sessions.retrieve("sess_1")

    assert isinstance(raised.value.__cause__, httpx.DecodingError)


def ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"ok": True})


def test_closing_the_client_leaves_a_caller_supplied_http_client_open() -> None:
    http = httpx.Client(transport=httpx.MockTransport(ok))

    Rally(api_key="rk_unit", base_url="https://rally.test", http_client=http).close()

    assert http.get("https://rally.test/").json() == {"ok": True}
    http.close()


def test_closing_the_client_closes_the_http_client_it_made() -> None:
    client = Rally(api_key="rk_unit", base_url="https://rally.test")

    client.close()

    assert client._http.is_closed


async def test_closing_the_async_client_leaves_a_caller_supplied_http_client_open() -> None:
    http = httpx.AsyncClient(transport=httpx.MockTransport(ok))

    await AsyncRally(api_key="rk_unit", base_url="https://rally.test", http_client=http).close()

    assert (await http.get("https://rally.test/")).json() == {"ok": True}
    await http.aclose()


async def test_closing_the_async_client_closes_the_http_client_it_made() -> None:
    async with AsyncRally(api_key="rk_unit", base_url="https://rally.test") as client:
        pass

    assert client._http.is_closed
