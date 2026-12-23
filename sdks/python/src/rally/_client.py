from __future__ import annotations

import asyncio
import itertools
import time
from collections.abc import Mapping, Sequence
from types import TracebackType
from typing import TYPE_CHECKING, Any, Literal, TypeVar, overload

import httpx

from . import _base
from ._base import ClientConfig, Deadline, RequestSpec, RetryDelay
from ._errors import RallyError
from ._models import RallyModel
from ._streaming import AsyncStream, Stream
from .types.responses import CompactionResponse, Response, ResponseStreamEvent
from .types.sessions import (
    AsyncEventPage,
    EventList,
    EventPage,
    ParticipantDeleted,
    ParticipantResult,
    Session,
    SessionDeleted,
    SessionEvent,
    SessionUpdated,
)

if TYPE_CHECKING:
    from typing_extensions import Self, Unpack

    from ._base import ClientOptions
    from .types.params import (
        ClientEventParam,
        CompactParams,
        ParticipantPutParams,
        ResponseCreateParams,
        SessionCreateParams,
        SessionUpdateParams,
    )

__all__ = ["AsyncRally", "Rally"]

M = TypeVar("M", bound=RallyModel)


class Rally(ClientConfig):
    """The Rally client.

    ``api_key`` and ``base_url`` default to ``RALLY_API_KEY`` and
    ``RALLY_BASE_URL``; there is no default server. ``max_retries``,
    ``retry_delay`` and ``timeout`` are off unless set: one attempt, no wait
    between attempts, no client-side time limit. ``timeout`` is in seconds and
    bounds each attempt: for a JSON answer, until its whole body is read; for
    a stream, until its headers arrive. ``retry_delay=(initial, max)`` spaces
    retries Rally gave no ``Retry-After`` for. ``default_headers`` go with
    every call. :meth:`with_options` changes any of these for some calls.

    Pass ``http_client`` to use your own ``httpx.Client`` (proxies,
    transports); the client then leaves closing it to you, and that client's
    own timeout applies when ``timeout`` is unset. httpx defaults to 5
    seconds, so build it with ``timeout=None`` for no client-side limit.
    """

    responses: Responses
    sessions: Sessions

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        max_retries: int | None = None,
        retry_delay: RetryDelay | None = None,
        timeout: float | None = None,
        default_headers: Mapping[str, str] | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        super().__init__(
            api_key=api_key,
            base_url=base_url,
            max_retries=max_retries,
            timeout=timeout,
            retry_delay=retry_delay,
            default_headers=default_headers,
        )
        self._owns_http = http_client is None
        self._http = http_client if http_client is not None else httpx.Client(timeout=None)
        self.responses = Responses(self)
        self.sessions = Sessions(self)

    def with_options(self, **options: Unpack[ClientOptions]) -> Self:
        """A client for some calls, with these options changed and the rest kept.

        It shares this client's connections, and closing it leaves them open:
        ``client.with_options(timeout=5.0, max_retries=2).sessions.retrieve(id)``.
        ``default_headers`` are added to this client's own.
        """
        copy = self._copy_with(options)
        copy._owns_http = False
        copy.responses = Responses(copy)
        copy.sessions = Sessions(copy)
        return copy

    def close(self) -> None:
        if self._owns_http:
            self._http.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, traceback: TracebackType | None
    ) -> None:
        self.close()

    def _send(self, spec: RequestSpec) -> tuple[httpx.Response, bytes]:
        """Sends ``spec``, trying again as ``max_retries`` allows.

        A JSON answer's body is read inside the attempt and returned with it; a
        stream returns once its headers arrive, with no body read.
        """
        request = self._build(self._http, spec)
        for attempt in itertools.count():
            deadline = Deadline(self.timeout)
            deadline.start(request)
            try:
                response = self._http.send(request, stream=True)
                streaming = False
                try:
                    deadline.check()
                    if response.is_success and spec.stream:
                        deadline.release(request)
                        streaming = True
                        break
                    content = self._read(response, request, deadline)
                finally:
                    if not streaming:
                        response.close()
            except (httpx.TransportError, _base._Expired) as error:
                wait = self._retry_wait(spec, attempt, None)
                if wait is None:
                    raise self._attempt_error(error) from error
                time.sleep(wait)
                continue
            except httpx.RequestError as error:
                raise self._transport_error(error) from error
            if response.is_success:
                return response, content
            wait = self._retry_wait(spec, attempt, response)
            if wait is None:
                raise _base.error_from_response(response, content)
            time.sleep(wait)
        try:
            _base.check_event_stream(response)
        except RallyError:
            response.close()
            raise
        return response, b""

    def _read(self, response: httpx.Response, request: httpx.Request, deadline: Deadline) -> bytes:
        chunks: list[bytes] = []
        deadline.bound_reads(request)
        for chunk in response.iter_bytes():
            chunks.append(chunk)
            deadline.check()
            deadline.bound_reads(request)
        return b"".join(chunks)

    def _call(self, spec: RequestSpec, model: type[M]) -> M:
        response, content = self._send(spec)
        return _base.parse(response, content, model)

    def _stream(self, spec: RequestSpec, reader: _base.EventReader[_base.T]) -> Stream[_base.T]:
        response, _ = self._send(spec)
        return Stream(response, reader, self._transport_error)


class Responses:
    """The stateless shape: ``POST /v1/responses`` and its compact endpoint."""

    def __init__(self, client: Rally) -> None:
        self._client = client

    @overload
    def create(
        self,
        *,
        stream: Literal[False] | None = None,
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ResponseCreateParams],
    ) -> Response: ...

    @overload
    def create(
        self,
        *,
        stream: Literal[True],
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ResponseCreateParams],
    ) -> Stream[ResponseStreamEvent]: ...

    @overload
    def create(
        self,
        *,
        stream: bool,
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ResponseCreateParams],
    ) -> Response | Stream[ResponseStreamEvent]: ...

    def create(
        self,
        *,
        stream: bool | None = None,
        extra_body: Mapping[str, object] | None = None,
        **params: Any,
    ) -> Response | Stream[ResponseStreamEvent]:
        """Creates a response. With ``stream=True``, returns its events as they happen."""
        spec = _base.create_response(params, stream, extra_body)
        if stream:
            return self._client._stream(spec, _base.ResponseEventReader())
        return self._client._call(spec, Response)

    def compact(
        self, *, extra_body: Mapping[str, object] | None = None, **params: Unpack[CompactParams]
    ) -> CompactionResponse:
        """Summarizes a transcript into one ``compaction`` item followed by the turns it kept."""
        return self._client._call(_base.compact(params, extra_body), CompactionResponse)


class Sessions:
    """The stateful shape: ``/v1/sessions``."""

    participants: Participants
    events: Events

    def __init__(self, client: Rally) -> None:
        self._client = client
        self.participants = Participants(client)
        self.events = Events(client)

    def create(
        self, *, extra_body: Mapping[str, object] | None = None, **params: Unpack[SessionCreateParams]
    ) -> Session:
        """Creates a session. It is not retried, since a repeat would create a second session."""
        return self._client._call(_base.create_session(params, extra_body), Session)

    def retrieve(self, session_id: str) -> Session:
        return self._client._call(_base.retrieve_session(session_id), Session)

    def update(
        self, session_id: str, *, extra_body: Mapping[str, object] | None = None, **params: Unpack[SessionUpdateParams]
    ) -> SessionUpdated:
        """Replaces the agent, budget or metadata given. ``budget=None`` removes the budget.

        The answer carries the events the update stored: a raised budget can run a queued turn here.
        """
        return self._client._call(_base.update_session(session_id, params, extra_body), SessionUpdated)

    def delete(self, session_id: str) -> SessionDeleted:
        return self._client._call(_base.delete_session(session_id), SessionDeleted)


class Participants:
    """``/v1/sessions/{session_id}/participants/{participant_id}``."""

    def __init__(self, client: Rally) -> None:
        self._client = client

    def put(
        self,
        session_id: str,
        participant_id: str,
        *,
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ParticipantPutParams],
    ) -> ParticipantResult:
        """Adds the participant, or replaces the one with this id."""
        return self._client._call(
            _base.put_participant(session_id, participant_id, params, extra_body), ParticipantResult
        )

    def delete(self, session_id: str, participant_id: str) -> ParticipantDeleted:
        return self._client._call(_base.delete_participant(session_id, participant_id), ParticipantDeleted)


class Events:
    """``/v1/sessions/{session_id}/events``."""

    def __init__(self, client: Rally) -> None:
        self._client = client

    @overload
    def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: Literal[False] | None = None,
        extra_body: Mapping[str, object] | None = None,
    ) -> EventList: ...

    @overload
    def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: Literal[True],
        extra_body: Mapping[str, object] | None = None,
    ) -> Stream[SessionEvent]: ...

    @overload
    def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: bool,
        extra_body: Mapping[str, object] | None = None,
    ) -> EventList | Stream[SessionEvent]: ...

    def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: bool | None = None,
        extra_body: Mapping[str, object] | None = None,
    ) -> EventList | Stream[SessionEvent]:
        """Posts events and runs the turn they start.

        Returns every event the request stored and the turn produced once it
        ends, or, with ``stream=True``, each event as it happens, text deltas
        included. When retries are on, an event without an ``id`` is given one.
        """
        new_id = _base.client_event_id if self._client.max_retries > 0 else None
        spec = _base.post_events(session_id, events, stream, extra_body, new_id=new_id)
        if stream:
            return self._client._stream(spec, _base.SessionEventReader())
        return self._client._call(spec, EventList)

    def list(self, session_id: str, *, after: int | None = None, limit: int | None = None) -> EventPage:
        """A page of the log: the events after sequence ``after``, oldest first, at most ``limit`` (500 when left out).

        Iterate the page for its own events, or ``page.auto_paging_iter()``
        for every event to the end of the log, fetched a page at a time.
        """
        page = self._client._call(_base.list_events(session_id, after, limit), EventPage)
        page._fetch = lambda after: self.list(session_id, after=after, limit=limit)
        return page


class AsyncRally(ClientConfig):
    """The async Rally client.

    It takes the same options as :class:`Rally`, with an ``httpx.AsyncClient``.
    A caller's ``http_client`` keeps its own timeout when ``timeout`` is unset;
    httpx defaults to 5 seconds, so build it with ``timeout=None`` for no limit.
    """

    responses: AsyncResponses
    sessions: AsyncSessions

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        max_retries: int | None = None,
        retry_delay: RetryDelay | None = None,
        timeout: float | None = None,
        default_headers: Mapping[str, str] | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        super().__init__(
            api_key=api_key,
            base_url=base_url,
            max_retries=max_retries,
            timeout=timeout,
            retry_delay=retry_delay,
            default_headers=default_headers,
        )
        self._owns_http = http_client is None
        self._http = http_client if http_client is not None else httpx.AsyncClient(timeout=None)
        self.responses = AsyncResponses(self)
        self.sessions = AsyncSessions(self)

    def with_options(self, **options: Unpack[ClientOptions]) -> Self:
        """A client for some calls, with these options changed; see :meth:`Rally.with_options`."""
        copy = self._copy_with(options)
        copy._owns_http = False
        copy.responses = AsyncResponses(copy)
        copy.sessions = AsyncSessions(copy)
        return copy

    async def close(self) -> None:
        if self._owns_http:
            await self._http.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, kind: type[BaseException] | None, error: BaseException | None, traceback: TracebackType | None
    ) -> None:
        await self.close()

    async def _send(self, spec: RequestSpec) -> tuple[httpx.Response, bytes]:
        """The async form of :meth:`Rally._send`."""
        request = self._build(self._http, spec)
        for attempt in itertools.count():
            deadline = Deadline(self.timeout)
            deadline.start(request)
            try:
                response = await self._http.send(request, stream=True)
                streaming = False
                try:
                    deadline.check()
                    if response.is_success and spec.stream:
                        deadline.release(request)
                        streaming = True
                        break
                    content = await self._read(response, request, deadline)
                finally:
                    if not streaming:
                        await response.aclose()
            except (httpx.TransportError, _base._Expired) as error:
                wait = self._retry_wait(spec, attempt, None)
                if wait is None:
                    raise self._attempt_error(error) from error
                await asyncio.sleep(wait)
                continue
            except httpx.RequestError as error:
                raise self._transport_error(error) from error
            if response.is_success:
                return response, content
            wait = self._retry_wait(spec, attempt, response)
            if wait is None:
                raise _base.error_from_response(response, content)
            await asyncio.sleep(wait)
        try:
            _base.check_event_stream(response)
        except RallyError:
            await response.aclose()
            raise
        return response, b""

    async def _read(self, response: httpx.Response, request: httpx.Request, deadline: Deadline) -> bytes:
        chunks: list[bytes] = []
        deadline.bound_reads(request)
        async for chunk in response.aiter_bytes():
            chunks.append(chunk)
            deadline.check()
            deadline.bound_reads(request)
        return b"".join(chunks)

    async def _call(self, spec: RequestSpec, model: type[M]) -> M:
        response, content = await self._send(spec)
        return _base.parse(response, content, model)

    async def _stream(self, spec: RequestSpec, reader: _base.EventReader[_base.T]) -> AsyncStream[_base.T]:
        response, _ = await self._send(spec)
        return AsyncStream(response, reader, self._transport_error)


class AsyncResponses:
    def __init__(self, client: AsyncRally) -> None:
        self._client = client

    @overload
    async def create(
        self,
        *,
        stream: Literal[False] | None = None,
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ResponseCreateParams],
    ) -> Response: ...

    @overload
    async def create(
        self,
        *,
        stream: Literal[True],
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ResponseCreateParams],
    ) -> AsyncStream[ResponseStreamEvent]: ...

    @overload
    async def create(
        self,
        *,
        stream: bool,
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ResponseCreateParams],
    ) -> Response | AsyncStream[ResponseStreamEvent]: ...

    async def create(
        self,
        *,
        stream: bool | None = None,
        extra_body: Mapping[str, object] | None = None,
        **params: Any,
    ) -> Response | AsyncStream[ResponseStreamEvent]:
        spec = _base.create_response(params, stream, extra_body)
        if stream:
            return await self._client._stream(spec, _base.ResponseEventReader())
        return await self._client._call(spec, Response)

    async def compact(
        self, *, extra_body: Mapping[str, object] | None = None, **params: Unpack[CompactParams]
    ) -> CompactionResponse:
        return await self._client._call(_base.compact(params, extra_body), CompactionResponse)


class AsyncSessions:
    participants: AsyncParticipants
    events: AsyncEvents

    def __init__(self, client: AsyncRally) -> None:
        self._client = client
        self.participants = AsyncParticipants(client)
        self.events = AsyncEvents(client)

    async def create(
        self, *, extra_body: Mapping[str, object] | None = None, **params: Unpack[SessionCreateParams]
    ) -> Session:
        return await self._client._call(_base.create_session(params, extra_body), Session)

    async def retrieve(self, session_id: str) -> Session:
        return await self._client._call(_base.retrieve_session(session_id), Session)

    async def update(
        self, session_id: str, *, extra_body: Mapping[str, object] | None = None, **params: Unpack[SessionUpdateParams]
    ) -> SessionUpdated:
        return await self._client._call(_base.update_session(session_id, params, extra_body), SessionUpdated)

    async def delete(self, session_id: str) -> SessionDeleted:
        return await self._client._call(_base.delete_session(session_id), SessionDeleted)


class AsyncParticipants:
    def __init__(self, client: AsyncRally) -> None:
        self._client = client

    async def put(
        self,
        session_id: str,
        participant_id: str,
        *,
        extra_body: Mapping[str, object] | None = None,
        **params: Unpack[ParticipantPutParams],
    ) -> ParticipantResult:
        spec = _base.put_participant(session_id, participant_id, params, extra_body)
        return await self._client._call(spec, ParticipantResult)

    async def delete(self, session_id: str, participant_id: str) -> ParticipantDeleted:
        return await self._client._call(_base.delete_participant(session_id, participant_id), ParticipantDeleted)


class AsyncEvents:
    def __init__(self, client: AsyncRally) -> None:
        self._client = client

    @overload
    async def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: Literal[False] | None = None,
        extra_body: Mapping[str, object] | None = None,
    ) -> EventList: ...

    @overload
    async def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: Literal[True],
        extra_body: Mapping[str, object] | None = None,
    ) -> AsyncStream[SessionEvent]: ...

    @overload
    async def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: bool,
        extra_body: Mapping[str, object] | None = None,
    ) -> EventList | AsyncStream[SessionEvent]: ...

    async def create(
        self,
        session_id: str,
        *,
        events: Sequence[ClientEventParam],
        stream: bool | None = None,
        extra_body: Mapping[str, object] | None = None,
    ) -> EventList | AsyncStream[SessionEvent]:
        new_id = _base.client_event_id if self._client.max_retries > 0 else None
        spec = _base.post_events(session_id, events, stream, extra_body, new_id=new_id)
        if stream:
            return await self._client._stream(spec, _base.SessionEventReader())
        return await self._client._call(spec, EventList)

    async def list(self, session_id: str, *, after: int | None = None, limit: int | None = None) -> AsyncEventPage:
        page = await self._client._call(_base.list_events(session_id, after, limit), AsyncEventPage)
        page._fetch = lambda after: self.list(session_id, after=after, limit=limit)
        return page
