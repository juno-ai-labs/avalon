package rally_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"testing"
	"time"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

func readResponseStream(t *testing.T, f *fakeRally) ([]string, error) {
	t.Helper()
	stream, err := f.client(t).Responses.NewStreaming(context.Background(), rally.ResponseNewParams{Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var types []string
	for stream.Next() {
		types = append(types, stream.Current().Type)
	}
	return types, stream.Err()
}

func TestResponseStreamSendsStreamTrueAndReadsEvents(t *testing.T) {
	f := newFakeRally(t, sse(
		"event: response.created\ndata: {\"type\":\"response.created\",\"sequence_number\":0,\"response\":{\"id\":\"resp_1\",\"status\":\"in_progress\",\"output\":[]}}\n\n",
		// No "type" field: the SSE event name stands in for it.
		"event: response.output_text.delta\ndata: {\"delta\":\"Hi\",\"output_index\":0}\n\n",
		"event: response.vendor.new_thing\ndata: {\"type\":\"response.vendor.new_thing\",\"shiny\":true}\n\n",
		"event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"status\":\"completed\",\"output\":[]}}\n\n",
	))
	types, err := readResponseStream(t, f)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"response.created", "response.output_text.delta", "response.vendor.new_thing", "response.completed"}
	if len(types) != len(want) {
		t.Fatalf("types = %v, want %v", types, want)
	}
	for i := range want {
		if types[i] != want[i] {
			t.Errorf("types = %v, want %v", types, want)
		}
	}
	got := f.requests[0]
	if got.body != `{"model":"m","stream":true}` || got.header.Get("Accept") != "text/event-stream" {
		t.Errorf("request = %s with Accept %q", got.body, got.header.Get("Accept"))
	}
}

func TestAnUnknownStreamEventKeepsItsFields(t *testing.T) {
	f := newFakeRally(t, sse(
		"data: {\"type\":\"response.vendor.new_thing\",\"shiny\":true}\n\n",
		"data: {\"type\":\"response.completed\",\"response\":{}}\n\n",
	))
	stream, err := f.client(t).Responses.NewStreaming(context.Background(), rally.ResponseNewParams{Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	if !stream.Next() {
		t.Fatalf("no first event: %v", stream.Err())
	}
	var fields map[string]any
	if err := json.Unmarshal(stream.Current().Raw, &fields); err != nil || fields["shiny"] != true {
		t.Errorf("Raw = %s, want shiny kept", stream.Current().Raw)
	}
}

func TestAResponseStreamCutShortIsAnError(t *testing.T) {
	f := newFakeRally(t, sse("event: response.created\ndata: {\"type\":\"response.created\"}\n\n"))
	types, err := readResponseStream(t, f)
	var rerr *rally.Error
	if !errors.As(err, &rerr) || rerr.Message != "the stream ended before Rally sent its final event" {
		t.Errorf("err = %v after %v, want the stream-ended error", err, types)
	}
	if !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Errorf("err = %v, want it to wrap io.ErrUnexpectedEOF", err)
	}
}

func TestAFailedResponseEndsTheStreamWithItsError(t *testing.T) {
	f := newFakeRally(t, sse(
		"data: {\"type\":\"response.created\"}\n\n",
		"data: {\"type\":\"response.failed\",\"response\":{\"status\":\"failed\",\"error\":{\"code\":\"upstream_error\",\"message\":\"The upstream failed (500): boom\"}}}\n\n",
	))
	types, err := readResponseStream(t, f)
	var rerr *rally.Error
	if !errors.As(err, &rerr) || rerr.Code != "upstream_error" || rerr.Message != "The upstream failed (500): boom" || rerr.StatusCode != 0 {
		t.Errorf("err = %+v, want upstream_error from the failed response", err)
	}
	if len(types) != 1 {
		t.Errorf("types = %v, want only the event before the failure", types)
	}
}

func TestASessionErrorEventEndsTheStreamWithItsError(t *testing.T) {
	f := newFakeRally(t, sse(
		"event: session.item.done\ndata: {\"id\":\"evt_1\",\"sequence\":1,\"type\":\"session.item.done\",\"turn_id\":null,\"item\":{\"type\":\"message\",\"role\":\"user\",\"content\":\"hi\"}}\n\n",
		"event: error\ndata: {\"type\":\"error\",\"error\":{\"code\":\"internal_error\",\"message\":\"Rally failed while running this request.\"}}\n\n",
	))
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "s", rally.EventNewParams{Events: []rally.ClientEvent{rally.MessageEvent{Content: rally.Text("hi")}}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var events []rally.SessionEvent
	for stream.Next() {
		events = append(events, stream.Current())
	}
	var rerr *rally.Error
	if !errors.As(stream.Err(), &rerr) || rerr.Code != "internal_error" || rerr.Type != "" {
		t.Errorf("err = %+v, want internal_error", stream.Err())
	}
	if len(events) != 1 || events[0].Sequence != 1 || events[0].Item.Content.Text != "hi" {
		t.Errorf("events = %+v, want the stored message first", events)
	}
}

func TestASessionStreamEndsCleanlyWithoutAFinalEvent(t *testing.T) {
	f := newFakeRally(t, sse("data: {\"type\":\"session.turn.queued\",\"sequence\":3,\"behind\":\"turn_1\"}\n\n"))
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "s", rally.EventNewParams{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	if !stream.Next() || stream.Current().Behind != "turn_1" || stream.Next() || stream.Err() != nil {
		t.Errorf("want one queued event then a clean end, got err %v", stream.Err())
	}
}

func TestASessionStreamCutInsideAnEventIsAnError(t *testing.T) {
	f := newFakeRally(t, sse(
		"data: {\"type\":\"session.turn.queued\",\"sequence\":3,\"behind\":\"turn_1\"}\n\n",
		"data: {\"type\":\"session.item.added\",\"seq",
	))
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "s", rally.EventNewParams{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var events []rally.SessionEvent
	for stream.Next() {
		events = append(events, stream.Current())
	}
	var rerr *rally.Error
	if !errors.As(stream.Err(), &rerr) || rerr.Message != "the stream ended in the middle of an event" {
		t.Errorf("err = %v, want the cut-short error", stream.Err())
	}
	if !errors.Is(stream.Err(), io.ErrUnexpectedEOF) {
		t.Errorf("err = %v, want it to wrap io.ErrUnexpectedEOF", stream.Err())
	}
	if len(events) != 1 || events[0].Behind != "turn_1" {
		t.Errorf("events = %+v, want the whole queued event first", events)
	}
}

func TestAStreamAnsweredWithJSONIsAnError(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"events":[]}`))
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "s", rally.EventNewParams{})
	var rerr *rally.Error
	if stream != nil || !errors.As(err, &rerr) || rerr.StatusCode != 200 || rerr.Message != `Rally answered 200 with "application/json" instead of an event stream` {
		t.Errorf("stream, err = %v, %v; want no stream and the not-a-stream error", stream, err)
	}
}

func TestARefusedStreamFailsBeforeAnyEvent(t *testing.T) {
	f := newFakeRally(t, answer(404, `{"error":{"type":"not_found_error","code":"session_not_found","param":null,"message":"No session with this id exists for this account."}}`))
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "missing", rally.EventNewParams{})
	var rerr *rally.Error
	if stream != nil || !errors.As(err, &rerr) || rerr.StatusCode != 404 || rerr.Code != "session_not_found" {
		t.Errorf("stream, err = %v, %v; want no stream and the 404", stream, err)
	}
}

func TestClosingAStreamEarlyEndsIt(t *testing.T) {
	f := newFakeRally(t, sse("data: {\"type\":\"response.created\"}\n\n", "data: {\"type\":\"response.in_progress\"}\n\n"))
	stream, err := f.client(t).Responses.NewStreaming(context.Background(), rally.ResponseNewParams{Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	if !stream.Next() {
		t.Fatal(stream.Err())
	}
	if err := stream.Close(); err != nil {
		t.Fatal(err)
	}
	if stream.Next() || stream.Err() != nil {
		t.Errorf("Next after Close read on, or reported %v", stream.Err())
	}
	if err := stream.Close(); err != nil {
		t.Errorf("a second Close = %v", err)
	}
}

func TestRangingOverAStreamYieldsItsEventsThenItsError(t *testing.T) {
	f := newFakeRally(t, sse(
		"data: {\"type\":\"session.turn.queued\",\"sequence\":3,\"behind\":\"turn_1\"}\n\n",
		"data: {\"type\":\"session.idle\",\"sequence\":4}\n\n",
		"event: error\ndata: {\"type\":\"error\",\"error\":{\"code\":\"internal_error\",\"message\":\"Rally failed.\"}}\n\n",
	))
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "s", rally.EventNewParams{})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for event, err := range stream.All() {
		if err != nil {
			var rerr *rally.Error
			if !errors.As(err, &rerr) {
				t.Fatalf("err = %v, want a *rally.Error", err)
			}
			got = append(got, "error "+rerr.Code)
			continue
		}
		got = append(got, event.Type)
	}
	want := []string{"session.turn.queued", "session.idle", "error internal_error"}
	if len(got) != 3 || got[0] != want[0] || got[1] != want[1] || got[2] != want[2] {
		t.Errorf("ranged = %v, want %v", got, want)
	}
}

func TestRangingOverACleanStreamYieldsNoError(t *testing.T) {
	f := newFakeRally(t, sse("data: {\"type\":\"session.idle\",\"sequence\":4}\n\n"))
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "s", rally.EventNewParams{})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for event, err := range stream.All() {
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, event.Type)
	}
	if len(got) != 1 || got[0] != "session.idle" {
		t.Errorf("ranged = %v, want one session.idle", got)
	}
}

func TestLeavingARangeOverAStreamClosesIt(t *testing.T) {
	released := make(chan struct{})
	f := newFakeRally(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"type\":\"session.in_progress\",\"sequence\":1}\n\n")
		w.(http.Flusher).Flush()
		// Held open until the client goes away.
		<-r.Context().Done()
		close(released)
	})
	stream, err := f.client(t).Sessions.Events.NewStreaming(context.Background(), "s", rally.EventNewParams{})
	if err != nil {
		t.Fatal(err)
	}
	// So a failure prints its message: the fake server waits for the client to go away.
	t.Cleanup(func() { _ = stream.Close() })
	for event, err := range stream.All() {
		if err != nil || event.Type != "session.in_progress" {
			t.Fatalf("event = %+v, err = %v", event, err)
		}
		break
	}
	select {
	case <-released:
	case <-time.After(5 * time.Second):
		t.Fatal("the server still holds the stream open after the loop was left")
	}
	if stream.Next() {
		t.Error("Next after the range reported an event, want a closed stream")
	}
}
