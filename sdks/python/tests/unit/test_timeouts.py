"""The ``timeout`` option against a real socket, since what it bounds is how httpx waits on one.

A local HTTP server answers on purpose too slowly in one way each: headers
that come late, a JSON body that trickles in, and a stream whose second event
comes after the timeout has passed.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from rally import AsyncRally, Rally, RallyError

PAUSE = 0.6
TIMEOUT = 0.25
SESSION = b'{"id":"sess_1","object":"session","status":"idle"}'
EVENT = 'event: session.{0}\ndata: {{"type":"session.{0}","sequence":{1}}}\n\n'


class _SlowRally(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    hits: dict[str, int]

    def log_message(self, format: str, *args: object) -> None:
        pass

    def _count(self) -> None:
        self.hits[self.path] = self.hits.get(self.path, 0) + 1

    def do_GET(self) -> None:
        self._count()
        if self.path == "/v1/sessions/late":
            time.sleep(PAUSE)
            self._json_head(len(SESSION))
            self.wfile.write(SESSION)
        elif self.path == "/v1/sessions/trickle":
            # Each piece comes well within the timeout; the whole body does not.
            self._json_head(len(SESSION))
            for index in range(0, len(SESSION), 8):
                self.wfile.write(SESSION[index : index + 8])
                self.wfile.flush()
                time.sleep(TIMEOUT / 3)

    def do_POST(self) -> None:
        self._count()
        self.rfile.read(int(self.headers["content-length"]))
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(EVENT.format("in_progress", 1).encode())
        self.wfile.flush()
        time.sleep(PAUSE)
        self.wfile.write(EVENT.format("idle", 2).encode())
        self.close_connection = True

    def _json_head(self, length: int) -> None:
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(length))
        self.end_headers()


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request: object, client_address: object) -> None:
        # A client that times out hangs up on a handler still writing; that is the point of the test.
        pass


@pytest.fixture(scope="module")
def server() -> Iterator[tuple[str, dict[str, int]]]:
    hits: dict[str, int] = {}
    handler = type("Handler", (_SlowRally,), {"hits": hits})
    httpd = _Server(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}", hits
    httpd.shutdown()
    httpd.server_close()


MESSAGE = f"Rally did not answer within {TIMEOUT:g} seconds."


def test_a_stream_outlives_the_timeout_once_its_headers_are_in(server: tuple[str, dict[str, int]]) -> None:
    url, _ = server
    with Rally(api_key="rk_unit", base_url=url, timeout=TIMEOUT) as client:
        stream = client.sessions.events.create("sess_1", events=[], stream=True)

        with stream:
            assert [event.type for event in stream] == ["session.in_progress", "session.idle"]


async def test_an_async_stream_outlives_the_timeout_once_its_headers_are_in(
    server: tuple[str, dict[str, int]],
) -> None:
    url, _ = server
    async with AsyncRally(api_key="rk_unit", base_url=url, timeout=TIMEOUT) as client:
        stream = await client.sessions.events.create("sess_1", events=[], stream=True)

        async with stream:
            assert [event.type async for event in stream] == ["session.in_progress", "session.idle"]


def test_a_json_body_that_trickles_past_the_timeout_raises(server: tuple[str, dict[str, int]]) -> None:
    url, _ = server
    with Rally(api_key="rk_unit", base_url=url, timeout=TIMEOUT) as client, pytest.raises(RallyError) as raised:
        client.sessions.retrieve("trickle")

    assert (raised.value.status, raised.value.message) == (None, MESSAGE)


async def test_an_async_json_body_that_trickles_past_the_timeout_raises(server: tuple[str, dict[str, int]]) -> None:
    url, _ = server
    async with AsyncRally(api_key="rk_unit", base_url=url, timeout=TIMEOUT) as client:
        with pytest.raises(RallyError) as raised:
            await client.sessions.retrieve("trickle")

    assert raised.value.message == MESSAGE


def test_late_headers_raise_the_timeout_after_each_attempt(server: tuple[str, dict[str, int]]) -> None:
    url, hits = server
    hits.pop("/v1/sessions/late", None)
    with (
        Rally(api_key="rk_unit", base_url=url, timeout=TIMEOUT, max_retries=1) as client,
        pytest.raises(RallyError) as raised,
    ):
        client.sessions.retrieve("late")

    assert raised.value.message == MESSAGE
    assert hits["/v1/sessions/late"] == 2
