package rally_test

import (
	"context"
	"slices"
	"testing"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

// readEvents reads a whole response stream.
func readEvents(t *testing.T, stream *rally.Stream[rally.ResponseStreamEvent]) []rally.ResponseStreamEvent {
	t.Helper()
	defer func() { _ = stream.Close() }()
	var events []rally.ResponseStreamEvent
	for stream.Next() {
		events = append(events, stream.Current())
	}
	if err := stream.Err(); err != nil {
		t.Fatal(err)
	}
	return events
}

// A stateless stream in the order Rally sends a function call.
var functionCallFrames = []string{
	"event: response.created\ndata: {\"type\":\"response.created\",\"sequence_number\":0,\"response\":{\"id\":\"r\",\"status\":\"in_progress\",\"output\":[],\"addressing\":{\"decision\":\"agent\",\"source\":\"model\",\"model\":\"test/addressing\"}}}\n\n",
	"event: response.in_progress\ndata: {\"type\":\"response.in_progress\",\"sequence_number\":1,\"response\":{\"id\":\"r\",\"status\":\"in_progress\",\"output\":[],\"addressing\":{\"decision\":\"agent\",\"source\":\"model\",\"model\":\"test/addressing\"}}}\n\n",
	"event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"sequence_number\":2,\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_1\",\"name\":\"get_weather\",\"arguments\":\"\",\"status\":\"in_progress\"}}\n\n",
	"event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"sequence_number\":3,\"item_id\":\"fc_1\",\"output_index\":0,\"delta\":\"{\\\"city\\\":\"}\n\n",
	"event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"sequence_number\":4,\"item_id\":\"fc_1\",\"output_index\":0,\"delta\":\"\\\"Paris\\\"}\"}\n\n",
	"event: response.function_call_arguments.done\ndata: {\"type\":\"response.function_call_arguments.done\",\"sequence_number\":5,\"item_id\":\"fc_1\",\"output_index\":0,\"arguments\":\"{\\\"city\\\":\\\"Paris\\\"}\"}\n\n",
	"event: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\"sequence_number\":6,\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_1\",\"name\":\"get_weather\",\"arguments\":\"{\\\"city\\\":\\\"Paris\\\"}\",\"status\":\"completed\"}}\n\n",
	"event: response.completed\ndata: {\"type\":\"response.completed\",\"sequence_number\":7,\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_1\",\"name\":\"get_weather\",\"arguments\":\"{\\\"city\\\":\\\"Paris\\\"}\",\"status\":\"completed\"}],\"addressing\":{\"decision\":\"agent\",\"source\":\"model\",\"model\":\"test/addressing\"}}}\n\n",
}

func streamFunctionCall(t *testing.T) []rally.ResponseStreamEvent {
	t.Helper()
	f := newFakeRally(t, sse(functionCallFrames...))
	stream, err := f.client(t).Responses.NewStreaming(context.Background(), rally.ResponseNewParams{Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	return readEvents(t, stream)
}

func TestAStreamedFunctionCallDecodesInOrderWithTheAddedItemEmptyAndTheArgumentsInTheDeltas(t *testing.T) {
	events := streamFunctionCall(t)
	const want = `{"city":"Paris"}`
	var types []string
	var deltas []string
	for _, event := range events {
		types = append(types, event.Type)
		if event.Type == rally.EventFunctionCallArgumentsDelta {
			deltas = append(deltas, event.Delta)
		}
	}
	wantTypes := []string{
		"response.created",
		"response.in_progress",
		"response.output_item.added",
		"response.function_call_arguments.delta",
		"response.function_call_arguments.delta",
		"response.function_call_arguments.done",
		"response.output_item.done",
		"response.completed",
	}
	if !slices.Equal(types, wantTypes) {
		t.Fatalf("event types = %q, want %q", types, wantTypes)
	}
	if added := events[2].Item; added == nil || added.Type != "function_call" || added.CallID != "call_1" || added.Arguments != "" {
		t.Errorf("added item = %+v, want a function call call_1 with empty arguments", added)
	}
	if wantDeltas := []string{`{"city":`, `"Paris"}`}; !slices.Equal(deltas, wantDeltas) {
		t.Errorf("deltas = %q, want %q", deltas, wantDeltas)
	}
	if got := events[5].Arguments; got != want {
		t.Errorf("done arguments = %q, want %q", got, want)
	}
	last := events[len(events)-1]
	if last.Response == nil {
		t.Fatalf("%s has no response", last.Type)
	}
	if out := last.Response.Output; len(out) != 1 || out[0].Arguments != want {
		t.Errorf("final output = %+v, want one function call with %s", out, want)
	}
}

func TestAStreamReadsAddressingFromTheCreatedAndTheFinalResponse(t *testing.T) {
	events := streamFunctionCall(t)
	want := rally.AddressingResult{Decision: "agent", Source: "model", Model: "test/addressing"}
	for _, event := range []rally.ResponseStreamEvent{events[0], events[len(events)-1]} {
		if event.Response == nil {
			t.Fatalf("%s has no response", event.Type)
		}
		if got := event.Response.Addressing; got == nil || *got != want {
			t.Errorf("%s addressing = %+v, want %+v", event.Type, got, want)
		}
	}
}
