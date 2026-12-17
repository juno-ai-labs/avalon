from __future__ import annotations

import pytest

from rally import RallyError
from rally._sse import ServerSentEvent, SSEDecoder


def feed_all(chunks: list[bytes]) -> list[ServerSentEvent]:
    decoder = SSEDecoder()
    return [event for chunk in chunks for event in decoder.feed(chunk)] + decoder.end()


def test_reads_a_named_event_with_its_data() -> None:
    events = feed_all([b'event: response.created\ndata: {"a":1}\n\n'])

    assert events == [ServerSentEvent(event="response.created", data='{"a":1}')]


def test_an_event_split_into_single_bytes_reads_the_same() -> None:
    body = b'event: one\ndata: {"text":"caf\xc3\xa9"}\n\nevent: two\ndata: 2\n\n'

    events = feed_all([body[index : index + 1] for index in range(len(body))])

    assert events == [
        ServerSentEvent(event="one", data='{"text":"café"}'),
        ServerSentEvent(event="two", data="2"),
    ]


def test_data_lines_join_with_newlines() -> None:
    events = feed_all([b"data: first\ndata:second\ndata:  third\n\n"])

    assert events == [ServerSentEvent(event="message", data="first\nsecond\n third")]


def test_crlf_and_cr_line_endings_end_lines_even_when_split_between_chunks() -> None:
    events = feed_all([b"event: a\r", b"\ndata: 1\r\n\r", b"\nevent: b\rdata: 2\r\r"])

    assert events == [ServerSentEvent(event="a", data="1"), ServerSentEvent(event="b", data="2")]


def test_comments_unknown_fields_and_blocks_without_data_dispatch_nothing() -> None:
    events = feed_all([b": keep-alive\n\nevent: ignored\n\nretry: 10\nfoo: bar\ndata: kept\n\n"])

    assert events == [ServerSentEvent(event="message", data="kept")]


def test_the_last_event_id_carries_onto_later_events() -> None:
    events = feed_all([b"id: 7\ndata: a\n\ndata: b\n\n"])

    assert [(event.id, event.data) for event in events] == [("7", "a"), ("7", "b")]


def test_a_leading_byte_order_mark_is_dropped() -> None:
    events = feed_all([b"\xef\xbb", b"\xbfdata: x\n\n"])

    assert events == [ServerSentEvent(event="message", data="x")]


@pytest.mark.parametrize("tail", [b"data: partial\n", b"data: partial", b"event: named\n", b": comment"])
def test_a_stream_that_ends_inside_an_event_raises_after_the_events_before_it(tail: bytes) -> None:
    decoder = SSEDecoder()

    completed = decoder.feed(b"data: complete\n\n" + tail)
    with pytest.raises(RallyError, match=r"^The stream ended in the middle of an event\.$"):
        decoder.end()

    assert completed == [ServerSentEvent(event="message", data="complete")]


def test_a_stream_that_ends_on_a_carriage_return_dispatches_its_last_event() -> None:
    events = feed_all([b"data: last\r\r"])

    assert events == [ServerSentEvent(event="message", data="last")]
