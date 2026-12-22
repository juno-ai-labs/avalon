from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest

from rally import AsyncRally, Rally

Handler = Callable[[httpx.Request], httpx.Response]


class Recorder:
    """An httpx transport that answers from a handler and keeps every request the client sent."""

    def __init__(self, handler: Handler) -> None:
        self.requests: list[httpx.Request] = []
        self._handler = handler

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self._handler(request)

    def body(self, index: int = -1) -> Any:
        return json.loads(self.requests[index].content)

    def client(self, *, api_key: str = "rk_unit", **options: Any) -> Rally:
        return Rally(
            api_key=api_key,
            base_url="https://rally.test",
            http_client=httpx.Client(transport=httpx.MockTransport(self)),
            **options,
        )

    def async_client(self, **options: Any) -> AsyncRally:
        return AsyncRally(
            api_key="rk_unit",
            base_url="https://rally.test",
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(self)),
            **options,
        )


def json_answer(body: object, status: int = 200, headers: dict[str, str] | None = None) -> Handler:
    return lambda request: httpx.Response(status, json=body, headers=headers)


def sse_answer(text: str) -> Handler:
    return lambda request: httpx.Response(200, content=text.encode(), headers={"content-type": "text/event-stream"})


@pytest.fixture(autouse=True)
def no_rally_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("RALLY_API_KEY", raising=False)
    monkeypatch.delenv("RALLY_BASE_URL", raising=False)
