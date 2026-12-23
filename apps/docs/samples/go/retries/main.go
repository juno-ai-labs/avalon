package main

import (
	"context"
	"fmt"
	"log"
	"time"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

func main() {
	if err := run(context.Background()); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) error {
	// docs:start
	client, err := rally.NewClient(
		rally.WithMaxRetries(2),
		rally.WithRetryDelay(500*time.Millisecond, 8*time.Second),
		rally.WithTimeout(30*time.Second),
	)
	if err != nil {
		return err
	}

	// Every option also works on a single call.
	response, err := client.Responses.New(ctx, rally.ResponseNewParams{
		Model: "deepseek/deepseek-v4.1-flash-1214",
		Input: rally.InputText("Say hello."),
	}, rally.WithTimeout(2*time.Minute))
	if err != nil {
		return err
	}
	fmt.Println(response.OutputText())
	// docs:end
	return nil
}
