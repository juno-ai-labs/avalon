package rally_test

import (
	"context"
	"testing"

	rally "github.com/juno-ai-labs/avalon/sdks/go"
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

// buildArguments does what an accumulator does: it starts from the added
// function call's arguments and appends each delta.
func buildArguments(events []rally.ResponseStreamEvent) string {
	var built string
	for _, event := range events {
		switch {
		case event.Type == rally.EventOutputItemAdded && event.Item != nil && event.Item.Type == "function_call":
			built = event.Item.Arguments
		case event.Type == rally.EventFunctionCallArgumentsDelta:
			built += event.Delta
		}
	}
	return built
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

func TestAStreamedFunctionCallBuildsItsArgumentsOnce(t *testing.T) {
	events := streamFunctionCall(t)
	const want = `{"city":"Paris"}`
	if got := buildArguments(events); got != want {
		t.Errorf("built arguments = %q, want %q", got, want)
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
