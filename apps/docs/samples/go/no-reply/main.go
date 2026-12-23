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

	response, err := client.Responses.New(ctx, rally.ResponseNewParams{
		Model: "deepseek/deepseek-v4.1-flash-1214",
		Participants: []rally.Participant{
			{ID: "p_maya", Name: "Maya"},
			{ID: "p_theo", Name: "Theo"},
		},
		Addressing: &rally.Addressing{AgentName: "Atlas"},
		Input: rally.InputItems(rally.InputMessage{
			Role: "user", Author: "p_maya", Content: rally.Text("Theo, did the launch email go out?"),
		}),
	})
	if err != nil {
		return err
	}

	for _, item := range response.Output {
		if item.Type == "rally:no_reply" {
			fmt.Println("No reply:", item.Reason)
		}
	}
	// docs:end
	return nil
}
