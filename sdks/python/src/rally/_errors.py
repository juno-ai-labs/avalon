from __future__ import annotations

__all__ = [
    "APIConnectionError",
    "APIStatusError",
    "APITimeoutError",
    "AuthenticationError",
    "BadRequestError",
    "ConflictError",
    "InternalServerError",
    "NotFoundError",
    "PaymentRequiredError",
    "PermissionDeniedError",
    "RallyError",
    "RateLimitError",
    "StreamError",
    "UnprocessableEntityError",
]


class RallyError(Exception):
    """Every failure the client raises, so ``except RallyError`` catches them all.

    A subclass says what kind of failure it was, so an ``except`` clause can
    name the one it handles: :class:`APIStatusError` and its subclasses for an
    answer outside 2xx, :class:`APIConnectionError` and :class:`APITimeoutError`
    for a call that never got an answer, :class:`StreamError` for a stream
    that failed after Rally accepted it. A misconfigured client raises
    ``RallyError`` itself.

    A non-2xx answer carries Rally's error body: ``status``, ``type``,
    ``code``, ``param`` (the field Rally rejected) and ``message``. A failure
    reported inside a stream carries ``code`` and ``message`` with no
    ``status``. A transport failure has no ``status`` and keeps the original
    exception as ``__cause__``.
    """

    status: int | None
    type: str | None
    code: str | None
    param: str | None
    message: str

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        type: str | None = None,
        code: str | None = None,
        param: str | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.type = type
        self.code = code
        self.param = param

    def __str__(self) -> str:
        label = " ".join(str(part) for part in (self.status, self.code) if part is not None)
        return f"{label}: {self.message}" if label else self.message

    def __repr__(self) -> str:
        return (
            f"{type(self).__name__}(status={self.status!r}, type={self.type!r}, code={self.code!r}, "
            f"param={self.param!r}, message={self.message!r})"
        )


class APIConnectionError(RallyError):
    """The connection failed: before Rally answered, or while a stream was being read.

    The ``httpx`` exception is ``__cause__``. One raised while reading a
    stream came after Rally accepted the request, so the turn may have run.
    """


class APITimeoutError(APIConnectionError):
    """An attempt ran past the client's ``timeout``."""


class APIStatusError(RallyError):
    """Rally answered with a status outside 2xx. ``status`` is always set."""


class BadRequestError(APIStatusError):
    """400: Rally rejected the request; ``param`` names the field."""


class AuthenticationError(APIStatusError):
    """401: the API key is missing or not valid."""


class PaymentRequiredError(APIStatusError):
    """402: the account or the session's budget has nothing left to spend."""


class PermissionDeniedError(APIStatusError):
    """403."""


class NotFoundError(APIStatusError):
    """404: there is no such session or participant."""


class ConflictError(APIStatusError):
    """409."""


class UnprocessableEntityError(APIStatusError):
    """422."""


class RateLimitError(APIStatusError):
    """429."""


class InternalServerError(APIStatusError):
    """500 and above: Rally or the model's provider failed."""


class StreamError(RallyError):
    """A stream whose content was wrong, on a connection that did not fail.

    An ``error`` or ``response.failed`` event, a response stream that ended
    before its final event, or any stream that ended in the middle of an
    event. ``status`` is ``None``, because the answer itself was a 200. A
    connection that drops while a stream is read raises
    :class:`APIConnectionError`.
    """


_STATUS_ERRORS: dict[int, type[APIStatusError]] = {
    400: BadRequestError,
    401: AuthenticationError,
    402: PaymentRequiredError,
    403: PermissionDeniedError,
    404: NotFoundError,
    409: ConflictError,
    422: UnprocessableEntityError,
    429: RateLimitError,
}


def status_error(status: int) -> type[APIStatusError]:
    """The error class for an answer's status."""
    return _STATUS_ERRORS.get(status, InternalServerError if status >= 500 else APIStatusError)
