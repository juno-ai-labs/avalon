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

	session, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent: rally.Agent{
			Model:      "deepseek/deepseek-v4.1-flash-1214",
			Addressing: &rally.Addressing{AgentName: "Atlas"},
			Tools:      []rally.Tool{rally.FunctionTool("create_ticket", "Files a ticket.", nil)},
		},
		Participants: []rally.Participant{{ID: "p_maya", Name: "Maya"}, {ID: "p_theo", Name: "Theo"}},
	})
	if err != nil {
		return err
	}

	pending := []rally.ClientEvent{
		rally.MessageEvent{Author: "p_maya", Content: rally.Text("Atlas, file a ticket for the demo.")},
	}
	for len(pending) > 0 {
		// Posting the last result resumes the turn, which may ask for more calls.
		list, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: pending})
		if err != nil {
			return err
		}
		pending = nil
		for _, event := range list.Data {
			if event.Type != rally.EventItemDone {
				continue
			}
			switch item := event.Item; {
			case item.Type == "function_call":
				fmt.Printf("Running %s for %s\n", item.Name, *item.OnBehalfOf)
				pending = append(pending, rally.ToolResultEvent{
					CallID: item.CallID, Output: rally.Text("Filed as TICKET-42"),
				})
			case item.Role == "assistant":
				fmt.Println(item.Content.Parts[0].Text)
			}
		}
	}
	// docs:end
	return nil
}
