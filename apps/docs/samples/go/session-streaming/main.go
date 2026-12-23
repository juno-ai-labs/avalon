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
	client, err := rally.NewClient()
	if err != nil {
		return err
	}

	session, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent:        rally.Agent{Model: "deepseek/deepseek-v4.1-flash-1214"},
		Participants: []rally.Participant{{ID: "p_theo", Name: "Theo"}},
	})
	if err != nil {
		return err
	}

	// docs:start
	stream, err := client.Sessions.Events.NewStreaming(ctx, session.ID, rally.EventNewParams{
		Events: []rally.ClientEvent{
			rally.MessageEvent{Author: "p_theo", Content: rally.Text("Atlas, summarize the plan.")},
		},
	})
	if err != nil {
		return err
	}
	defer stream.Close()

	for stream.Next() {
		switch event := stream.Current(); event.Type {
		case rally.EventTurnOutputTextDelta:
			fmt.Print(event.Delta)
		case rally.EventTurnCompleted:
			fmt.Println("\ncost:", event.Usage.Cost)
		}
	}
	if err := stream.Err(); err != nil {
		return err
	}
	// docs:end
	return nil
}
