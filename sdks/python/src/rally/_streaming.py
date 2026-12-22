from __future__ import annotations

from collections.abc import AsyncIterator, Callable, Iterator
from types import TracebackType
from typing import TYPE_CHECKING, Generic, TypeVar

import httpx

from ._base import EventReader
from ._errors import RallyError
from ._sse import ServerSentEvent, SSEDecoder

if TYPE_CHECKING:
    from typing_extensions import Self

__all__ = ["AsyncStream", "Stream"]

T = TypeVar("T")

# Turns an httpx failure into a RallyError without the API key; the client that sent the request supplies it.
OnError = Callable[[httpx.RequestError], RallyError]


class Stream(Generic[T]):
    """Typed events from a streamed request, read as they arrive.

    Iterate it once. Use it as a context manager, or call :meth:`close`, to
    release the connection when you stop early. A failure event raises
    :class:`rally.RallyError`, and so does a response stream that ends before
    its final event, or any stream cut off in the middle of an event.
    """

    def __init__(self, response: httpx.Response, reader: EventReader[T], on_error: OnError) -> None:
        self._response = response
        self._reader = reader
        self._on_error = on_error
        self._iterator = self._events()

    def __iter__(self) -> Iterator[T]:
        return self._iterator

    def __next__(self) -> T:
        return next(self._iterator)

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, traceback: TracebackType | None
    ) -> None:
        self.close()

    def close(self) -> None:
        self._response.close()

    def _events(self) -> Iterator[T]:
        decoder = SSEDecoder()
        try:
            for chunk in self._response.iter_bytes():
                yield from _typed(self._reader, decoder.feed(chunk))
                if self._reader.done:
                    return
            yield from _typed(self._reader, decoder.end())
            self._reader.end()
        except httpx.RequestError as error:
            raise self._on_error(error) from error
        finally:
            self._response.close()


class AsyncStream(Generic[T]):
    """The async form of :class:`Stream`: ``async for`` over it, ``async with`` to close it."""

    def __init__(self, response: httpx.Response, reader: EventReader[T], on_error: OnError) -> None:
        self._response = response
        self._reader = reader
        self._on_error = on_error
        self._iterator = self._events()

    def __aiter__(self) -> AsyncIterator[T]:
        return self._iterator

    async def __anext__(self) -> T:
        return await self._iterator.__anext__()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, kind: type[BaseException] | None, error: BaseException | None, traceback: TracebackType | None
    ) -> None:
        await self.close()

    async def close(self) -> None:
        await self._response.aclose()

    async def _events(self) -> AsyncIterator[T]:
        decoder = SSEDecoder()
        try:
            async for chunk in self._response.aiter_bytes():
                for event in _typed(self._reader, decoder.feed(chunk)):
                    yield event
                if self._reader.done:
                    return
            for event in _typed(self._reader, decoder.end()):
                yield event
            self._reader.end()
        except httpx.RequestError as error:
            raise self._on_error(error) from error
        finally:
            await self._response.aclose()


def _typed(reader: EventReader[T], events: list[ServerSentEvent]) -> Iterator[T]:
    """The typed events among these, up to the stream's final event."""
    for sse in events:
        event = reader.read(sse)
        if event is not None:
            yield event
        if reader.done:
            return
