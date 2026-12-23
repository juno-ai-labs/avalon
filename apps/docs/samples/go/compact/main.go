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

	model := "deepseek/deepseek-v4.1-flash-1214"
	participants := []rally.Participant{
		{ID: "p_maya", Name: "Maya"},
		{ID: "p_theo", Name: "Theo"},
	}

	compacted, err := client.Responses.Compact(ctx, rally.CompactParams{
		Model:        model,
		Participants: participants,
		Input: rally.InputItems(
			rally.InputMessage{Role: "user", Author: "p_maya", Content: rally.Text("Atlas, we ship on Friday.")},
			rally.InputMessage{Role: "assistant", Content: rally.Text("Noted: the release is on Friday.")},
			rally.InputMessage{Role: "user", Author: "p_theo", Content: rally.Text("Atlas, what is left to do?")},
		),
	})
	if err != nil {
		return err
	}

	// One compaction item, then the unanswered messages.
	var transcript []rally.InputItem
	for _, item := range compacted.Output {
		transcript = append(transcript, item)
	}

	response, err := client.Responses.New(ctx, rally.ResponseNewParams{
		Model: model, Participants: participants, Input: rally.InputItems(transcript...),
	})
	if err != nil {
		return err
	}
	fmt.Println(response.OutputText())
	// docs:end
	return nil
}
