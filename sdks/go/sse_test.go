package rally

import (
	"errors"
	"io"
	"strings"
	"testing"
	"testing/iotest"
)

func readAll(t *testing.T, r io.Reader) ([]sseEvent, error) {
	t.Helper()
	reader := newSSEReader(r)
	var events []sseEvent
	for {
		event, err := reader.next()
		if err != nil {
			return events, err
		}
		events = append(events, event)
	}
}

func TestSSEReaderParsesFramesSplitAcrossReads(t *testing.T) {
	body := "event: response.output_text.delta\ndata: {\"delta\":\"Echo: \"}\n\n" +
		"event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n"
	// One byte per read, so every frame and line is split.
	events, err := readAll(t, iotest.OneByteReader(strings.NewReader(body)))
	if !errors.Is(err, io.EOF) {
		t.Fatalf("err = %v, want io.EOF", err)
	}
	want := []sseEvent{
		{event: "response.output_text.delta", data: `{"delta":"Echo: "}`},
		{event: "response.completed", data: `{"type":"response.completed"}`},
	}
	if len(events) != len(want) || events[0] != want[0] || events[1] != want[1] {
		t.Errorf("events = %+v, want %+v", events, want)
	}
}

func TestSSEReaderJoinsMultiLineDataAndHandlesEveryLineEnding(t *testing.T) {
	body := "data: first\r\ndata: second\r\n\r\n" + // CRLF
		"data:third\rdata:  fourth\r\r" + // CR; no space, then two spaces
		"data\ndata:fifth\n\n" // a field with no colon has an empty value
	events, err := readAll(t, strings.NewReader(body))
	if !errors.Is(err, io.EOF) {
		t.Fatalf("err = %v", err)
	}
	want := []string{"first\nsecond", "third\n fourth", "\nfifth"}
	if len(events) != len(want) {
		t.Fatalf("events = %+v, want data %q", events, want)
	}
	for i, event := range events {
		if event.data != want[i] || event.event != "" {
			t.Errorf("event %d = %+v, want data %q and no name", i, event, want[i])
		}
	}
}

func TestSSEReaderSkipsCommentsAndBlocksWithoutData(t *testing.T) {
	body := "\xEF\xBB\xBF: keep-alive\n\n" + // a BOM, then a comment
		"event: ping\n\n" + // a name with no data is no event
		"id: 7\nretry: 10\ndata: x\n\n"
	events, err := readAll(t, strings.NewReader(body))
	if !errors.Is(err, io.EOF) {
		t.Fatalf("err = %v", err)
	}
	if len(events) != 1 || events[0] != (sseEvent{data: "x"}) {
		t.Errorf("events = %+v, want only data x, with the ping's name not carried over", events)
	}
}

func TestSSEReaderReportsABodyThatEndsInsideAnEvent(t *testing.T) {
	cases := []string{
		"data: whole\n\ndata: cut",          // a partial line
		"data: whole\n\ndata: cut\n",        // a whole line, no closing blank line
		"data: whole\n\nevent: session.x\n", // a name with no closing blank line
	}
	for _, body := range cases {
		events, err := readAll(t, strings.NewReader(body))
		var rerr *Error
		if !errors.As(err, &rerr) || rerr.Message != "the stream ended in the middle of an event" {
			t.Errorf("%q: err = %v, want the cut-short error", body, err)
		}
		if len(events) != 1 || events[0].data != "whole" {
			t.Errorf("%q: events = %+v, want the whole event first", body, events)
		}
	}
	// A comment or a blank line after the last event is not inside one.
	for _, body := range []string{"data: whole\n\n: keep-alive\n", "data: whole\n\n\n"} {
		if _, err := readAll(t, strings.NewReader(body)); !errors.Is(err, io.EOF) {
			t.Errorf("%q: err = %v, want io.EOF", body, err)
		}
	}
}

func TestSSEReaderReturnsTheBodysOwnError(t *testing.T) {
	broken := errors.New("connection reset")
	reader := io.MultiReader(strings.NewReader("data: a\n\ndata: b\n"), iotest.ErrReader(broken))
	events, err := readAll(t, reader)
	if !errors.Is(err, broken) || len(events) != 1 {
		t.Errorf("events, err = %+v, %v; want one event then the connection's error", events, err)
	}
}

func TestSSEReaderSkipsBlankDataSentAsAKeepAlive(t *testing.T) {
	events, err := readAll(t, strings.NewReader("data:\n\ndata\n\ndata:  \n\ndata: {}\n\n"))
	if !errors.Is(err, io.EOF) {
		t.Fatalf("err = %v", err)
	}
	if len(events) != 1 || events[0].data != "{}" {
		t.Errorf("events = %+v, want only the one with data {}", events)
	}
}
