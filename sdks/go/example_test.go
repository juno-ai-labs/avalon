package rally_test

// These examples are the README's, compiled with the tests so they cannot
// drift from the API. They have no Output comment, so they are not run.

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

func ExampleNewClient() {
	client, err := rally.NewClient(
		rally.WithBaseURL("https://rally.example.com"),
		rally.WithAPIKey(os.Getenv("RALLY_API_KEY")),
	)
	if err != nil {
		log.Fatal(err)
	}
	_ = client
}

func ExampleResponseService_New() {
	client, err := rally.NewClient()
	if err != nil {
		log.Fatal(err)
	}
	resp, err := client.Responses.New(context.Background(), rally.ResponseNewParams{
		Model: "openai/gpt-5-mini",
		Input: rally.InputText("Say hello in French."),
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(resp.OutputText())
}

func ExampleResponseService_NewStreaming() {
	client, err := rally.NewClient()
	if err != nil {
		log.Fatal(err)
	}
	stream, err := client.Responses.NewStreaming(context.Background(), rally.ResponseNewParams{
		Model: "openai/gpt-5-mini",
		Input: rally.InputText("Write a haiku about rain."),
	})
	if err != nil {
		log.Fatal(err)
	}
	defer stream.Close() //nolint:errcheck // the README idiom; a read stream's Close has nothing to report
	for stream.Next() {
		if event := stream.Current(); event.Type == rally.EventOutputTextDelta {
			fmt.Print(event.Delta)
		}
	}
	if err := stream.Err(); err != nil {
		log.Fatal(err)
	}
}

func Example_multiPerson() {
	client, err := rally.NewClient()
	if err != nil {
		log.Fatal(err)
	}
	ctx := context.Background()
	params := rally.ResponseNewParams{
		Model: "openai/gpt-5-mini",
		Participants: []rally.Participant{
			{ID: "maya", Name: "Maya", Tools: []rally.Tool{
				rally.FunctionTool("book_flight", "Books a flight on Maya's card.", map[string]any{
					"type":       "object",
					"properties": map[string]any{"to": map[string]any{"type": "string"}},
				}),
			}},
			{ID: "leo", Name: "Leo"},
		},
	}
	transcript := []rally.InputItem{
		rally.InputMessage{Role: "user", Author: "leo", Content: rally.Text("Maya, are you free Friday?")},
		rally.InputMessage{Role: "user", Author: "maya", Content: rally.Text("Yes. Agent, book me a flight to Lisbon.")},
	}
	params.Input = rally.InputItems(transcript...)
	resp, err := client.Responses.New(ctx, params)
	if err != nil {
		log.Fatal(err)
	}

	// Send everything Rally returned back with the next request; answer
	// each function call with its output.
	for _, item := range resp.Output {
		transcript = append(transcript, item)
		switch item.Type {
		case rally.ItemNoReply:
			fmt.Println("The message was for the people, not the agent.")
		case rally.ItemRefusedCall:
			fmt.Println("Refused:", item.Message)
		case rally.ItemFunctionCall:
			fmt.Printf("%s(%s)", item.Name, item.Arguments)
			if item.OnBehalfOf != nil { // nil when the call acted for no one
				fmt.Print(" for ", *item.OnBehalfOf)
			}
			fmt.Println()
			transcript = append(transcript, rally.FunctionCallOutput{CallID: item.CallID, Output: rally.Text(`{"booked":true}`)})
		}
	}
	params.Input = rally.InputItems(transcript...)
	if resp, err = client.Responses.New(ctx, params); err != nil {
		log.Fatal(err)
	}
	fmt.Println(resp.OutputText())
}

func ExampleSessionService_New() {
	client, err := rally.NewClient()
	if err != nil {
		log.Fatal(err)
	}
	ctx := context.Background()
	session, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent: rally.Agent{
			Model: "openai/gpt-5-mini",
			Tools: []rally.Tool{rally.FunctionTool("lookup_order", "Finds an order by id.", nil)},
		},
		Participants: []rally.Participant{
			{ID: "maya", Name: "Maya", Tools: []rally.Tool{
				// Runs inside Rally with Maya's token, only in turns that act for her.
				rally.MCPTool("calendar", "https://mcp.example.com/calendar", rally.Secret(os.Getenv("MAYA_CALENDAR_TOKEN"))),
			}},
			{ID: "leo", Name: "Leo"},
		},
	})
	if err != nil {
		log.Fatal(err)
	}

	list, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
		rally.MessageEvent{Author: "leo", Content: rally.Text("Where is order 42?")},
	}})
	if err != nil {
		log.Fatal(err)
	}
	for _, event := range list.Data {
		// The turn hands function calls to you and waits for their results.
		if event.Type == rally.EventItemDone && event.Item.Type == rally.ItemFunctionCall {
			_, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
				rally.ToolResultEvent{CallID: event.Item.CallID, Output: rally.Text(`{"status":"shipped"}`)},
			}})
			if err != nil {
				log.Fatal(err)
			}
		}
	}

	// Read the log from any sequence on.
	for event, err := range client.Sessions.Events.All(ctx, session.ID, rally.EventListParams{After: rally.Ptr[int64](0)}) {
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println(event.Sequence, event.Type)
	}
}

func ExampleStream_All() {
	client, err := rally.NewClient()
	if err != nil {
		log.Fatal(err)
	}
	stream, err := client.Responses.NewStreaming(context.Background(), rally.ResponseNewParams{
		Model: "openai/gpt-5-mini",
		Input: rally.InputText("Write a haiku about rain."),
	})
	if err != nil {
		log.Fatal(err)
	}
	for event, err := range stream.All() {
		if err != nil {
			log.Fatal(err)
		}
		if event.Type == rally.EventOutputTextDelta {
			fmt.Print(event.Delta)
		}
	}
}

func ExampleError() {
	client, err := rally.NewClient()
	if err != nil {
		log.Fatal(err)
	}
	_, err = client.Responses.New(context.Background(), rally.ResponseNewParams{Model: ""})
	var rerr *rally.Error
	if errors.As(err, &rerr) {
		fmt.Println(rerr.StatusCode, rerr.Code, rerr.Param) // 400 invalid_field model
	}
}
