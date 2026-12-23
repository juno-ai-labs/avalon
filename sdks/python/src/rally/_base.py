"""What the sync and async clients share: configuration, request building, retries, and decoding.

Neither client builds a request or reads a response on its own; both call
these functions and differ only in how they wait on the network.
"""

from __future__ import annotations

import email.utils
import json
import os
import random
import re
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Generic, TypedDict, TypeVar, cast, get_args
from urllib.parse import quote

import httpx

from ._errors import APIConnectionError, APITimeoutError, RallyError, StreamError, status_error
from ._models import RallyModel, model_converter
from ._sse import ServerSentEvent
from ._version import __version__
from .types.responses import ResponseStreamEvent
from .types.sessions import SessionEvent

if TYPE_CHECKING:
    from typing_extensions import Self, Unpack

M = TypeVar("M", bound=RallyModel)
T = TypeVar("T")

RetryDelay = tuple[float, float]
"""``(initial, max)`` seconds: the backoff before a retry Rally gave no ``Retry-After`` for."""

# Printable ASCII with no space: what a bearer token can be inside an HTTP header.
_HEADER_SAFE = re.compile(r"[\x21-\x7e]+")

# A number in [0, 1), for the backoff's jitter. Tests replace it.
_jitter: Callable[[], float] = random.random


class ClientOptions(TypedDict, total=False):
    """The options :meth:`rally.Rally.with_options` can change for the calls made through its copy."""

    timeout: float | None
    max_retries: int
    retry_delay: RetryDelay | None
    default_headers: Mapping[str, str]


@dataclass(frozen=True)
class RequestSpec:
    """One API call, before it is addressed and signed."""

    method: str
    path: str
    # Kept out of the repr: a body can carry an MCP token, and a traceback with locals prints the spec.
    body: Mapping[str, Any] | None = field(default=None, repr=False)
    query: Mapping[str, int] | None = None
    stream: bool = False
    # False when sending the request twice could do the work twice.
    retryable: bool = True


class _Secret:
    """Holds a secret so that ``repr``, ``vars`` and debuggers show a mask instead."""

    __slots__ = ("value",)

    def __init__(self, value: str) -> None:
        self.value = value

    def __repr__(self) -> str:
        return "_Secret('********')"


class _Headers:
    """The caller's extra headers, masked like the key: one of them may carry a credential."""

    __slots__ = ("value",)

    def __init__(self, value: Mapping[str, str]) -> None:
        self.value = dict(value)

    def __repr__(self) -> str:
        return f"_Headers({sorted(self.value)!r})"


class _Expired(Exception):
    """An attempt ran past the client's timeout."""


class Deadline:
    """One attempt's timeout: for a JSON answer, until its whole body is read; for a stream, until its headers arrive.

    httpx bounds each network operation by the request's ``timeout``
    extension, read as the operation starts. The attempt starts with every
    operation bounded by the whole timeout, bounds the body's reads by the time
    left, checks the clock after each operation, and lifts the read bound once
    a stream's headers are in, so a slow event (a long tool call) does not end
    the stream.
    """

    __slots__ = ("_at", "seconds")

    def __init__(self, seconds: float | None) -> None:
        self.seconds = seconds
        self._at = None if seconds is None else time.monotonic() + seconds

    def start(self, request: httpx.Request) -> None:
        if self.seconds is not None:
            request.extensions["timeout"] = httpx.Timeout(self.seconds).as_dict()

    def check(self) -> None:
        if self._at is not None and time.monotonic() >= self._at:
            raise _Expired

    def bound_reads(self, request: httpx.Request) -> None:
        if self._at is not None:
            left = max(self._at - time.monotonic(), 0.0)
            request.extensions["timeout"] = {**request.extensions["timeout"], "read": left}

    def release(self, request: httpx.Request) -> None:
        if self._at is not None:
            request.extensions["timeout"] = {**request.extensions["timeout"], "read": None}


class ClientConfig:
    """The settings a client resolves at construction, from options or the environment."""

    base_url: str
    max_retries: int
    timeout: float | None
    retry_delay: RetryDelay | None

    def __init__(
        self,
        *,
        api_key: str | None,
        base_url: str | None,
        max_retries: int | None,
        timeout: float | None,
        retry_delay: RetryDelay | None,
        default_headers: Mapping[str, str] | None,
    ) -> None:
        api_key = api_key or os.environ.get("RALLY_API_KEY") or None
        base_url = base_url or os.environ.get("RALLY_BASE_URL") or None
        if base_url is None:
            raise RallyError(
                "No Rally base URL: pass base_url to the client or set the RALLY_BASE_URL environment variable."
            )
        if api_key is None:
            raise RallyError(
                "No Rally API key: pass api_key to the client or set the RALLY_API_KEY environment variable."
            )
        if not _HEADER_SAFE.fullmatch(api_key):
            # The message never echoes the key: a key read from a file with its newline is still a secret.
            raise RallyError(
                "api_key contains characters not allowed in an HTTP header (whitespace, control or non-ASCII)."
            )
        self._api_key = _Secret(api_key)
        self.base_url = base_url.rstrip("/")
        self._headers = _Headers({})
        self._configure(
            max_retries=max_retries or 0,
            timeout=timeout,
            retry_delay=retry_delay,
            default_headers=default_headers or {},
        )

    def _configure(self, **options: Unpack[ClientOptions]) -> None:
        """Sets the options given, checked; ``with_options`` calls it on a copy."""
        if "max_retries" in options:
            max_retries = options["max_retries"]
            if max_retries < 0:
                raise ValueError("max_retries must be zero or more")
            self.max_retries = max_retries
        if "timeout" in options:
            timeout = options["timeout"]
            if timeout is not None and not (isinstance(timeout, (int, float)) and timeout > 0):
                raise ValueError("timeout must be a positive number of seconds, or None")
            self.timeout = timeout
        if "retry_delay" in options:
            delay = options["retry_delay"]
            if delay is not None:
                initial, maximum = delay
                if initial < 0 or maximum < 0:
                    raise ValueError("retry_delay must be two numbers of seconds, zero or more")
                delay = (initial, max(initial, maximum))
            self.retry_delay = delay
        if "default_headers" in options:
            self._headers = _Headers({**self._headers.value, **options["default_headers"]})

    def _copy_with(self, options: ClientOptions) -> Self:
        copy = object.__new__(type(self))
        copy.__dict__.update(self.__dict__)
        copy._configure(**options)
        return copy

    @property
    def api_key(self) -> str:
        return self._api_key.value

    def __repr__(self) -> str:
        return f"{type(self).__name__}(base_url={self.base_url!r})"

    def _transport_error(self, error: httpx.RequestError) -> RallyError:
        """A failure before Rally answered, as a :class:`RallyError` that cannot contain the API key."""
        message = f"{type(error).__name__}: {error}".replace(self.api_key, "********")
        if isinstance(error, httpx.TimeoutException):
            # The caller's own http_client timed out; the client's `timeout` is reported by _attempt_error.
            return APITimeoutError(f"The connection to Rally timed out: {message}")
        return APIConnectionError(f"The connection to Rally failed: {message}")

    def _attempt_error(self, error: httpx.TransportError | _Expired) -> RallyError:
        """An attempt that failed before Rally's answer was read: a timeout, or a connection failure."""
        if isinstance(error, _Expired) or (self.timeout is not None and isinstance(error, httpx.TimeoutException)):
            return APITimeoutError(f"Rally did not answer within {self.timeout:g} seconds.")
        return self._transport_error(error)

    def _build(self, http: httpx.Client | httpx.AsyncClient, spec: RequestSpec) -> httpx.Request:
        # Set in order, case-insensitively, so a caller's header replaces ours rather than joining it.
        headers = httpx.Headers(
            {
                "Authorization": f"Bearer {self.api_key}",
                "Accept": "text/event-stream" if spec.stream else "application/json",
                "User-Agent": f"rally-sdk-python/{__version__}",
            }
        )
        content: bytes | None = None
        if spec.body is not None:
            content = json.dumps(spec.body, default=_json_default).encode()
            headers["Content-Type"] = "application/json"
        for name, value in self._headers.value.items():
            headers[name] = value
        return http.build_request(
            spec.method,
            self.base_url + spec.path,
            params=dict(spec.query) if spec.query else None,
            content=content,
            headers=headers,
            timeout=self.timeout if self.timeout is not None else httpx.USE_CLIENT_DEFAULT,
        )

    def _retry_wait(self, spec: RequestSpec, attempt: int, response: httpx.Response | None) -> float | None:
        """Seconds to wait before trying ``spec`` again after ``attempt`` (0 for the first), or None to stop.

        ``response`` is the answer that attempt got; None when it got none.
        """
        if not spec.retryable or attempt >= self.max_retries:
            return None
        if response is not None:
            if response.status_code not in (408, 429) and response.status_code < 500:
                return None
            asked = retry_after(response)
            if asked is not None:
                return asked
        return backoff(attempt, self.retry_delay, _jitter)


def _json_default(value: object) -> object:
    # An item from an earlier response, sent back as input, goes as Rally sent it.
    if isinstance(value, RallyModel):
        return value._data
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def retry_after(response: httpx.Response) -> float | None:
    """Seconds a ``Retry-After`` header asks to wait, in seconds or as an HTTP date; None when there is none."""
    value = response.headers.get("retry-after", "").strip()
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        pass
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    return max(0.0, when.timestamp() - time.time())


def backoff(attempt: int, delay: RetryDelay | None, jitter: Callable[[], float]) -> float:
    """The wait before the retry after ``attempt`` (0 for the first) when Rally named none.

    A random share of a ceiling that starts at the initial delay and doubles
    with each retry, never past the maximum, so clients retrying an overloaded
    server spread out. No delay set: no wait.
    """
    if delay is None:
        return 0.0
    initial, maximum = delay
    ceiling = min(initial * 2.0 ** min(attempt, 64), maximum)
    return jitter() * ceiling


def check_event_stream(response: httpx.Response) -> None:
    """Raises unless a 2xx answer to a streamed request is an event stream.

    A proxy that drops ``Accept`` gets JSON back; reading that as a stream
    would yield nothing and no error.
    """
    content_type = response.headers.get("content-type")
    if (content_type or "").split(";")[0].strip().lower() != "text/event-stream":
        raise RallyError(
            f"Rally answered {response.status_code} with {content_type or 'no content type'} "
            "instead of an event stream.",
            status=response.status_code,
        )


def segment(value: str, name: str) -> str:
    """One path segment, percent-encoded so an id cannot change the route."""
    if not isinstance(value, str) or value == "":
        raise ValueError(f"{name} must be a non-empty string")
    return "/" + quote(value, safe="")


def error_from_response(response: httpx.Response, content: bytes) -> RallyError:
    """Rally's error body, ``content``, as a :class:`RallyError`."""
    status = response.status_code
    try:
        body = json.loads(content)
    except ValueError:
        body = None
    error = body.get("error") if isinstance(body, dict) else None
    if not isinstance(error, dict):
        return status_error(status)(
            f"Rally answered {status} {response.reason_phrase} without an error body.", status=status
        )
    return _error_from_body(error, status=status, fallback=f"Rally answered {status}.")


def _error_from_body(error: object, *, status: int | None, fallback: str) -> RallyError:
    fields = error if isinstance(error, dict) else {}

    def text(name: str) -> str | None:
        value = fields.get(name)
        return value if isinstance(value, str) else None

    kind: type[RallyError] = StreamError if status is None else status_error(status)
    return kind(
        text("message") or fallback,
        status=status,
        type=text("type"),
        code=text("code"),
        param=text("param"),
    )


def parse(response: httpx.Response, content: bytes, model: type[M]) -> M:
    try:
        data = json.loads(content)
    except ValueError as error:
        raise RallyError(f"Rally answered {response.status_code} with a body that is not JSON.") from error
    if not isinstance(data, dict):
        raise RallyError(f"Rally answered {response.status_code} with JSON that is not an object.")
    return model(data)


class EventReader(Generic[T]):
    """Turns one route's server-sent events into typed events, raising on a failure event."""

    done = False

    def read(self, event: ServerSentEvent) -> T | None:
        raise NotImplementedError

    def end(self) -> None:
        """Called when the stream closes; raises when it closed too early."""


def _event_data(event: ServerSentEvent) -> dict[str, Any]:
    try:
        data = json.loads(event.data)
    except ValueError as error:
        raise StreamError(f"Rally sent a {event.event!r} event whose data is not JSON.") from error
    if not isinstance(data, dict):
        raise StreamError(f"Rally sent a {event.event!r} event whose data is not a JSON object.")
    if "type" not in data:
        data = {"type": event.event, **data}
    return data


_response_event = model_converter(list(get_args(ResponseStreamEvent)))
_session_event = model_converter(list(get_args(SessionEvent)))


class ResponseEventReader(EventReader[ResponseStreamEvent]):
    """``POST /v1/responses`` with ``stream: true``: ends at ``response.completed`` or ``response.incomplete``."""

    def read(self, event: ServerSentEvent) -> ResponseStreamEvent | None:
        data = _event_data(event)
        kind = data["type"]
        if kind == "error":
            raise _error_from_body(data.get("error", data), status=None, fallback="The stream failed.")
        if kind == "response.failed":
            response = data.get("response")
            error = response.get("error") if isinstance(response, dict) else None
            raise _error_from_body(error, status=None, fallback="The response failed.")
        if kind in ("response.completed", "response.incomplete"):
            self.done = True
        return cast(ResponseStreamEvent, _response_event(data))

    def end(self) -> None:
        if not self.done:
            raise StreamError("The stream ended before the response completed.")


class SessionEventReader(EventReader[SessionEvent]):
    """``POST /v1/sessions/{id}/events`` streamed: runs until the server has nothing more for this request."""

    def read(self, event: ServerSentEvent) -> SessionEvent | None:
        data = _event_data(event)
        if data["type"] == "error":
            raise _error_from_body(data.get("error", data), status=None, fallback="The session request failed.")
        return cast(SessionEvent, _session_event(data))


# The requests, one function per operation, shared by both clients.


def _body(params: Mapping[str, Any], extra_body: Mapping[str, object] | None) -> dict[str, Any]:
    return {**params, **(extra_body or {})}


def create_response(
    params: Mapping[str, Any], stream: bool | None, extra_body: Mapping[str, object] | None
) -> RequestSpec:
    body = _body(params, extra_body)
    if stream is not None:
        body["stream"] = stream
    return RequestSpec("POST", "/v1/responses", body, stream=stream is True)


def compact(params: Mapping[str, Any], extra_body: Mapping[str, object] | None) -> RequestSpec:
    return RequestSpec("POST", "/v1/responses/compact", _body(params, extra_body))


def create_session(params: Mapping[str, Any], extra_body: Mapping[str, object] | None) -> RequestSpec:
    # A retried create could leave a second session behind.
    return RequestSpec("POST", "/v1/sessions", _body(params, extra_body), retryable=False)


def retrieve_session(session_id: str) -> RequestSpec:
    return RequestSpec("GET", "/v1/sessions" + segment(session_id, "session_id"))


def update_session(session_id: str, params: Mapping[str, Any], extra_body: Mapping[str, object] | None) -> RequestSpec:
    return RequestSpec("POST", "/v1/sessions" + segment(session_id, "session_id"), _body(params, extra_body))


def delete_session(session_id: str) -> RequestSpec:
    return RequestSpec("DELETE", "/v1/sessions" + segment(session_id, "session_id"))


def _participant_path(session_id: str, participant_id: str) -> str:
    return (
        "/v1/sessions" + segment(session_id, "session_id") + "/participants" + segment(participant_id, "participant_id")
    )


def put_participant(
    session_id: str, participant_id: str, params: Mapping[str, Any], extra_body: Mapping[str, object] | None
) -> RequestSpec:
    return RequestSpec("PUT", _participant_path(session_id, participant_id), _body(params, extra_body))


def delete_participant(session_id: str, participant_id: str) -> RequestSpec:
    return RequestSpec("DELETE", _participant_path(session_id, participant_id))


def post_events(
    session_id: str,
    events: Sequence[Mapping[str, Any]],
    stream: bool | None,
    extra_body: Mapping[str, object] | None,
    *,
    new_id: Callable[[], str] | None,
) -> RequestSpec:
    """``new_id`` is set when retries are on: every event then carries a client id, which the server stores once."""
    if new_id is not None:
        events = [event if "id" in event else {**event, "id": new_id()} for event in events]
    body = _body({"events": list(events)}, extra_body)
    return RequestSpec(
        "POST", "/v1/sessions" + segment(session_id, "session_id") + "/events", body, stream=stream is True
    )


def list_events(session_id: str, after: int | None, limit: int | None) -> RequestSpec:
    query = {name: value for name, value in (("after", after), ("limit", limit)) if value is not None}
    return RequestSpec("GET", "/v1/sessions" + segment(session_id, "session_id") + "/events", query=query)


def client_event_id() -> str:
    return str(uuid.uuid4())
