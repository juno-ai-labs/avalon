from __future__ import annotations

__all__ = ["RallyError"]


class RallyError(Exception):
    """Every failure the client raises.

    A non-2xx answer carries Rally's error body: ``status``, ``type``,
    ``code``, ``param`` (the field Rally rejected) and ``message``. A failure
    reported inside a stream carries ``code`` and ``message`` with no
    ``status``. A transport failure has no ``status`` and keeps the original
    exception as ``__cause__``. A misconfigured client has neither.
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
            f"RallyError(status={self.status!r}, type={self.type!r}, code={self.code!r}, "
            f"param={self.param!r}, message={self.message!r})"
        )
