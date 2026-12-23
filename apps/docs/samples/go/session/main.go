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
	// docs:start create
	client, err := rally.NewClient()
	if err != nil {
		return err
	}

	session, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent: rally.Agent{
			Model:        "deepseek/deepseek-v4.1-flash-1214",
			Instructions: "You help a small team plan their week.",
			Addressing:   &rally.Addressing{AgentName: "Atlas"},
		},
		Participants: []rally.Participant{
			{ID: "p_maya", Name: "Maya"},
			{ID: "p_theo", Name: "Theo"},
		},
	})
	if err != nil {
		return err
	}
	fmt.Println(session.ID)
	// docs:end

	// docs:start message
	list, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{
		Events: []rally.ClientEvent{
			rally.MessageEvent{Author: "p_maya", Content: rally.Text("Atlas, what should we do first?")},
		},
	})
	if err != nil {
		return err
	}
	for _, event := range list.Data {
		if event.Type == rally.EventItemDone && event.Item.Role == "assistant" {
			fmt.Println(event.Item.Content.Parts[0].Text)
		}
	}
	// docs:end
	return nil
}
