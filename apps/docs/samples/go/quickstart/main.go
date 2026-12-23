package main

import (
	"context"
	"fmt"
	"log"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

func main() {
	client, err := rally.NewClient() // reads RALLY_BASE_URL and RALLY_API_KEY
	if err != nil {
		log.Fatal(err)
	}

	response, err := client.Responses.New(context.Background(), rally.ResponseNewParams{
		Model: "deepseek/deepseek-v4.1-flash-1214",
		Participants: []rally.Participant{
			{ID: "p_maya", Name: "Maya"},
			{ID: "p_theo", Name: "Theo"},
		},
		Addressing: &rally.Addressing{AgentName: "Atlas"},
		Input: rally.InputItems(rally.InputMessage{
			Role: "user", Author: "p_maya", Content: rally.Text("Atlas, what is 17 times 23?"),
		}),
	})
	if err != nil {
		log.Fatal(err)
	}

	fmt.Println(response.OutputText())
}
