package main

import (
	"context"
	"errors"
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

	_, err = client.Responses.New(ctx, rally.ResponseNewParams{
		Model: "", Input: rally.InputText("Hello"),
	})
	var rallyErr *rally.Error
	if errors.As(err, &rallyErr) {
		fmt.Println(rallyErr.StatusCode, rallyErr.Code, rallyErr.Param) // 400 invalid_field model
	}
	// docs:end
	return nil
}
