package main

import (
	"context"
	"fmt"
	"log"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

func main() {
	if err := run(context.Background()); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) error {
	// docs:start
	client, err := rally.NewClient()
	if err != nil {
		return err
	}

	params := rally.ResponseNewParams{
		Model: "deepseek/deepseek-v4.1-flash-1214",
		Participants: []rally.Participant{
			{ID: "p_maya", Name: "Maya"},
			{ID: "p_theo", Name: "Theo"},
		},
		Addressing: &rally.Addressing{AgentName: "Atlas"},
		Tools: []rally.Tool{
			rally.FunctionTool("read_calendar", "Reads the asker's calendar for today.", nil),
		},
	}
	transcript := []rally.InputItem{
		rally.InputMessage{Role: "user", Author: "p_theo", Content: rally.Text("Atlas, am I free at noon?")},
	}

	params.Input = rally.InputItems(transcript...)
	response, err := client.Responses.New(ctx, params)
	if err != nil {
		return err
	}

	for _, item := range response.Output {
		transcript = append(transcript, item)
		if item.Type != "function_call" {
			continue
		}
		// Run the call as the person it acts for, never as whoever typed last.
		output := readCalendar(item.OnBehalfOf)
		transcript = append(transcript, rally.FunctionCallOutput{
			CallID: item.CallID, Output: rally.Text(output),
		})
	}

	params.Input = rally.InputItems(transcript...)
	response, err = client.Responses.New(ctx, params)
	if err != nil {
		return err
	}
	fmt.Println(response.OutputText())
	// docs:end
	return nil
}

func readCalendar(participantID *string) string {
	if participantID == nil {
		return "No one asked."
	}
	return *participantID + " is free from 12:00 to 13:30"
}
