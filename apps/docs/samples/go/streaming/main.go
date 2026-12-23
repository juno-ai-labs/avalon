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

	stream, err := client.Responses.NewStreaming(ctx, rally.ResponseNewParams{
		Model: "deepseek/deepseek-v4.1-flash-1214",
		Input: rally.InputText("Write a haiku about Postgres."),
	})
	if err != nil {
		return err
	}
	defer stream.Close()

	for stream.Next() {
		switch event := stream.Current(); event.Type {
		case rally.EventOutputTextDelta:
			fmt.Print(event.Delta)
		case rally.EventResponseCompleted:
			fmt.Println("\ncost:", event.Response.Usage.Cost)
		}
	}
	if err := stream.Err(); err != nil {
		return err
	}
	// docs:end
	return nil
}
