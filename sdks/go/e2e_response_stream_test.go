package rally_test

import (
	"context"
	"slices"
	"testing"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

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

// A streamed stateless response among people carries addressing on its
// responses, and a function call's arguments once.
func TestStreamedResponseCarriesAddressingAndFunctionCallArgumentsOnce(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	stream, err := client.Responses.NewStreaming(context.Background(), rally.ResponseNewParams{
		Model:        "test/model",
		Participants: roster,
		Tools:        []rally.Tool{rally.FunctionTool("get_weather", "The weather in a city.", map[string]any{"type": "object"})},
		Input:        rally.InputItems(userMessage("ann", `call get_weather {"city":"Paris"}`)),
	})
	if err != nil {
		t.Fatal(err)
	}
	events := readEvents(t, stream)

	var types []string
	for _, event := range events {
		types = append(types, event.Type)
	}
	if slices.Contains(types, "rally:addressing.decided") {
		t.Errorf("event types = %v, want no rally:addressing.decided", types)
	}
	for _, event := range []rally.ResponseStreamEvent{events[0], events[len(events)-1]} {
		if event.Response == nil {
			t.Fatalf("%s has no response", event.Type)
		}
		if got := event.Response.Addressing; got == nil || got.Decision != "agent" || got.Source != "model" {
			t.Errorf("%s addressing = %+v, want agent, decided by the model", event.Type, got)
		}
	}

	const want = `{"city":"Paris"}`
	if got := buildArguments(events); got != want {
		t.Errorf("built arguments = %q, want %q", got, want)
	}
	for _, event := range events {
		if event.Type == rally.EventOutputItemDone && (event.Item == nil || event.Item.Arguments != want) {
			t.Errorf("done item = %+v, want arguments %s", event.Item, want)
		}
	}
}
