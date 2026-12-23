package main

import (
	"context"
	"fmt"
	"log"
	"os"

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

	calendar := rally.MCPTool("calendar", "https://mcp.example.com/calendar",
		rally.Secret(os.Getenv("MAYA_CALENDAR_TOKEN")))

	session, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent: rally.Agent{
			Model:      "deepseek/deepseek-v4.1-flash-1214",
			Addressing: &rally.Addressing{AgentName: "Atlas"},
		},
		Participants: []rally.Participant{
			{ID: "p_maya", Name: "Maya", Tools: []rally.Tool{calendar}},
			{ID: "p_theo", Name: "Theo"},
		},
	})
	if err != nil {
		return err
	}

	ask := func(author, content string) error {
		list, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{
			Events: []rally.ClientEvent{rally.MessageEvent{Author: author, Content: rally.Text(content)}},
		})
		if err != nil {
			return err
		}
		for _, event := range list.Data {
			if event.Type != rally.EventItemDone {
				continue
			}
			switch event.Item.Type {
			case "mcp_call":
				fmt.Printf("%s ran for %s\n", event.Item.Name, *event.Item.OnBehalfOf)
			case "rally:refused_call":
				fmt.Println("Refused:", event.Item.Code)
			}
		}
		return nil
	}

	// Runs with Maya's token.
	if err := ask("p_maya", "Atlas, what is on my calendar today?"); err != nil {
		return err
	}
	// Refused: the tool is Maya's.
	if err := ask("p_theo", "Atlas, what is on Maya's calendar?"); err != nil {
		return err
	}
	// docs:end
	return nil
}
