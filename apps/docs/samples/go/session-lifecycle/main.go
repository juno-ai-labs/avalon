package main

import (
	"context"
	"fmt"
	"log"

	rally "github.com/juno-ai-labs/avalon/sdks/go"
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

	created, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent:        rally.Agent{Model: "deepseek/deepseek-v4.1-flash-1214"},
		Participants: []rally.Participant{{ID: "p_maya", Name: "Maya"}},
	})
	if err != nil {
		return err
	}
	sessionID := created.ID

	// docs:start retrieve
	session, err := client.Sessions.Get(ctx, sessionID)
	if err != nil {
		return err
	}
	fmt.Println(session.Status, session.Usage.Cost)
	// docs:end

	// docs:start update
	updated, err := client.Sessions.Update(ctx, sessionID, rally.SessionUpdateParams{
		Budget:   &rally.BudgetParam{Limit: 5},
		Metadata: map[string]any{"team": "growth"},
	})
	if err != nil {
		return err
	}
	fmt.Println("budget:", updated.Budget.Limit)
	// docs:end

	// docs:start put-participant
	ines, err := client.Sessions.Participants.Put(ctx, sessionID, "p_ines", rally.ParticipantPutParams{
		Name: "Ines",
	})
	if err != nil {
		return err
	}
	fmt.Println("joined:", ines.Name)
	// docs:end

	// docs:start remove-participant
	left, err := client.Sessions.Participants.Delete(ctx, sessionID, "p_ines")
	if err != nil {
		return err
	}
	fmt.Println("removed:", left.Deleted)
	// docs:end

	// docs:start list
	var after int64
	for {
		page, err := client.Sessions.Events.List(ctx, sessionID, rally.EventListParams{
			After: &after, Limit: rally.Ptr[int64](100),
		})
		if err != nil {
			return err
		}
		for _, event := range page.Data {
			fmt.Println(event.Sequence, event.Type)
		}
		after = page.LastSequence
		if !page.HasMore {
			break
		}
	}
	// docs:end

	// docs:start delete
	deleted, err := client.Sessions.Delete(ctx, sessionID)
	if err != nil {
		return err
	}
	fmt.Println("deleted:", deleted.Deleted)
	// docs:end
	return nil
}
