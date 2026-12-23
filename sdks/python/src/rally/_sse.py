"""The one server-sent events parser, used by every streamed route.

It follows the WHATWG event-stream rules: lines end in CRLF, LF or CR; a
blank line dispatches the event; ``data`` lines join with a newline; a line
starting with a colon is a comment. The standard drops an event the
stream ends in the middle of; Rally ends every event with a blank line, so a
body that stops inside one was cut short, and :meth:`SSEDecoder.end` raises.
"""

from __future__ import annotations

import codecs
import re
from dataclasses import dataclass

from ._errors import StreamError

_LINE_END = re.compile(r"\r\n|\r|\n")


@dataclass(frozen=True)
class ServerSentEvent:
    """One dispatched event: its ``event`` name (``"message"`` when unnamed), ``data`` and ``id``."""

    event: str
    data: str
    id: str | None = None


class SSEDecoder:
    """Turns bytes, in chunks split anywhere, into :class:`ServerSentEvent` objects."""

    def __init__(self) -> None:
        self._text = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self._pending = ""
        self._started = False
        self._event = ""
        self._data: list[str] = []
        self._last_id: str | None = None

    def feed(self, chunk: bytes) -> list[ServerSentEvent]:
        """Reads one chunk and returns the events it completed."""
        return self._lines(self._text.decode(chunk), final=False)

    def end(self) -> list[ServerSentEvent]:
        """Reads what is left when the stream closes; raises when it closed inside an event."""
        events = self._lines(self._text.decode(b"", final=True), final=True)
        if self._pending or self._event or self._data:
            raise StreamError("The stream ended in the middle of an event.")
        return events

    def _lines(self, text: str, *, final: bool) -> list[ServerSentEvent]:
        if not self._started and text:
            self._started = True
            text = text.removeprefix("\ufeff")
        buffer = self._pending + text
        events: list[ServerSentEvent] = []
        start = 0
        while True:
            match = _LINE_END.search(buffer, start)
            # A CR at the very end may be the first half of a CRLF, unless the stream has ended.
            if match is None or (not final and match.group() == "\r" and match.end() == len(buffer)):
                break
            event = self._line(buffer[start : match.start()])
            start = match.end()
            if event is not None:
                events.append(event)
        self._pending = buffer[start:]
        return events

    def _line(self, line: str) -> ServerSentEvent | None:
        if line == "":
            return self._dispatch()
        if line.startswith(":"):
            return None
        field, colon, value = line.partition(":")
        if colon and value.startswith(" "):
            value = value[1:]
        if field == "event":
            self._event = value
        elif field == "data":
            self._data.append(value)
        elif field == "id" and "\0" not in value:
            self._last_id = value
        return None

    def _dispatch(self) -> ServerSentEvent | None:
        data, name = self._data, self._event
        self._data, self._event = [], ""
        if not data:
            return None
        return ServerSentEvent(event=name or "message", data="\n".join(data), id=self._last_id)
