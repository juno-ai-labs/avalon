package rally_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

// The end-to-end suite: the eleven behaviors docs/sdks.md lists, each run
// against the real server. The scripted model answers "Echo: <text>", calls
// a tool for "call <tool> {json}", says "Result: <output>" after a tool
// result, and the addressing model answers "people" for "(people)".

var roster = []rally.Participant{{ID: "ann", Name: "Ann"}, {ID: "bob", Name: "Bob"}}

func userMessage(author, text string) rally.InputMessage {
	return rally.InputMessage{Role: "user", Author: author, Content: rally.Text(text)}
}

// 1. A stateless reply, read through OutputText.
func TestStatelessReplyReadThroughOutputText(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	resp, err := client.Responses.New(context.Background(), rally.ResponseNewParams{Model: "test/model", Input: rally.InputText("hello there")})
	if err != nil {
		t.Fatal(err)
	}
	if got := resp.OutputText(); got != "Echo: hello there" {
		t.Errorf("OutputText() = %q, want %q", got, "Echo: hello there")
	}
	if resp.Status != "completed" || resp.Object != "response" || resp.Model != "test/model" {
		t.Errorf("status, object, model = %q, %q, %q", resp.Status, resp.Object, resp.Model)
	}
	if resp.Usage == nil || resp.Usage.TotalTokens != 15 || resp.Usage.CostDetails.UpstreamInferenceCost != 0.001 {
		t.Errorf("usage = %+v, want 15 tokens and an inference cost of 0.001", resp.Usage)
	}
}

// 2. A streamed stateless reply whose text deltas join to the final text.
func TestStreamedReplyDeltasJoinToFinalText(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	stream, err := client.Responses.NewStreaming(context.Background(), rally.ResponseNewParams{Model: "test/model", Input: rally.InputText("stream this")})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var deltas []string
	var final *rally.Response
	var types []string
	for stream.Next() {
		event := stream.Current()
		types = append(types, event.Type)
		switch event.Type {
		case rally.EventOutputTextDelta:
			deltas = append(deltas, event.Delta)
		case rally.EventResponseCompleted:
			final = event.Response
		}
	}
	if err := stream.Err(); err != nil {
		t.Fatal(err)
	}
	if len(deltas) != 2 || strings.Join(deltas, "") != "Echo: stream this" {
		t.Errorf("deltas = %q, want two that join to %q", deltas, "Echo: stream this")
	}
	if final == nil || final.OutputText() != "Echo: stream this" {
		t.Fatalf("final response = %+v, want one whose OutputText is %q", final, "Echo: stream this")
	}
	if types[0] != rally.EventResponseCreated || types[len(types)-1] != rally.EventResponseCompleted {
		t.Errorf("event types = %v, want response.created first and response.completed last", types)
	}
}

// 3. A function call handed back, answered with function_call_output, and
// the model's Result reply. The call is made in a conversation among
// people, for Ann, and is sent back with her as its on_behalf_of.
func TestFunctionCallAnsweredWithOutputGetsResultReply(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	ctx := context.Background()
	ask := userMessage("ann", `call get_weather {"city":"Paris"}`)
	params := rally.ResponseNewParams{
		Model:        "test/model",
		Participants: roster,
		Tools:        []rally.Tool{rally.FunctionTool("get_weather", "The weather in a city.", map[string]any{"type": "object"})},
		Input:        rally.InputItems(ask),
	}
	first, err := client.Responses.New(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Output) != 1 || first.Output[0].Type != "function_call" {
		t.Fatalf("output = %+v, want one function_call", first.Output)
	}
	call := first.Output[0]
	if call.Name != "get_weather" || call.Arguments != `{"city":"Paris"}` || call.OnBehalfOf == nil || *call.OnBehalfOf != "ann" {
		t.Errorf("call = %s(%s) for %v, want get_weather({\"city\":\"Paris\"}) for ann", call.Name, call.Arguments, call.OnBehalfOf)
	}

	input := []rally.InputItem{ask}
	for _, item := range first.Output {
		input = append(input, item)
	}
	input = append(input, rally.FunctionCallOutput{CallID: call.CallID, Output: rally.Text("sunny")})
	params.Input = rally.InputItems(input...)
	second, err := client.Responses.New(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	if got := second.OutputText(); got != "Result: sunny" {
		t.Errorf("OutputText() = %q, want %q", got, "Result: sunny")
	}
}

// 3, continued. A message from the developer, with no author, among people:
// the call acts for no one, so Rally returns it with on_behalf_of null and
// will continue it only if the call comes back with that null.
func TestFunctionCallForNoOneAmongPeopleIsContinuedWithItsNullOnBehalfOf(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	ctx := context.Background()
	ask := rally.InputMessage{Role: "user", Content: rally.Text("call get_time")}
	params := rally.ResponseNewParams{
		Model:        "test/model",
		Participants: roster,
		Tools:        []rally.Tool{rally.FunctionTool("get_time", "The time now.", map[string]any{"type": "object"})},
		Input:        rally.InputItems(ask),
	}
	first, err := client.Responses.New(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Output) != 1 || first.Output[0].Type != "function_call" {
		t.Fatalf("output = %+v, want one function_call", first.Output)
	}
	call := first.Output[0]
	if call.Name != "get_time" || call.OnBehalfOf != nil || !strings.Contains(string(call.Raw), `"on_behalf_of":null`) {
		t.Errorf("call = %s for %v, raw %s; want get_time with on_behalf_of null", call.Name, call.OnBehalfOf, call.Raw)
	}

	params.Input = rally.InputItems(ask, call, rally.FunctionCallOutput{CallID: call.CallID, Output: rally.Text("noon")})
	second, err := client.Responses.New(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	if got := second.OutputText(); got != "Result: noon" {
		t.Errorf("OutputText() = %q, want %q", got, "Result: noon")
	}
}

// 4. A message among people returns rally:no_reply.
func TestMessageAmongPeopleReturnsNoReply(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	resp, err := client.Responses.New(context.Background(), rally.ResponseNewParams{
		Model:        "test/model",
		Participants: roster,
		Input:        rally.InputItems(userMessage("ann", "Bob, lunch at noon? (people)")),
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(resp.Output) != 1 || resp.Output[0].Type != "rally:no_reply" || resp.Output[0].Reason != "people" {
		t.Fatalf("output = %+v, want one rally:no_reply for the people", resp.Output)
	}
	if resp.Addressing == nil || resp.Addressing.Decision != "people" || resp.Addressing.Source != "model" {
		t.Errorf("addressing = %+v, want decision people from the model", resp.Addressing)
	}
	if resp.OutputText() != "" {
		t.Errorf("OutputText() = %q, want none", resp.OutputText())
	}
}

// 5. A personal tool asked for by someone else returns rally:refused_call
// naming its owner.
func TestPersonalToolForSomeoneElseIsRefusedNamingOwner(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	resp, err := client.Responses.New(context.Background(), rally.ResponseNewParams{
		Model: "test/model",
		Participants: []rally.Participant{
			{ID: "ann", Name: "Ann", Tools: []rally.Tool{rally.FunctionTool("pay", "Pays from Ann's account.", nil)}},
			{ID: "bob", Name: "Bob"},
		},
		Input: rally.InputItems(userMessage("bob", `call pay {"amount":5}`)),
	})
	if err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(resp.Output, func(item rally.OutputItem) bool { return item.Type == "rally:refused_call" })
	if i < 0 {
		t.Fatalf("output = %+v, want a rally:refused_call", resp.Output)
	}
	refused := resp.Output[i]
	if refused.Code != "tool_belongs_to_another_participant" || refused.Name != "pay" || refused.OnBehalfOf == nil || *refused.OnBehalfOf != "bob" {
		t.Errorf("refused = %s %s for %v, want tool_belongs_to_another_participant pay for bob", refused.Code, refused.Name, refused.OnBehalfOf)
	}
	if !strings.Contains(refused.Message, "personal tool of Ann") {
		t.Errorf("message = %q, want it to name Ann as the owner", refused.Message)
	}
}

// 6. Compaction returns one compaction item, and its output continues the
// conversation.
func TestCompactionReturnsOneCompactionItem(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	ctx := context.Background()
	compacted, err := client.Responses.Compact(ctx, rally.CompactParams{
		Model: "test/model",
		Input: rally.InputItems(
			userMessage("", "hello"),
			rally.InputMessage{Role: "assistant", Content: rally.Parts(rally.ContentPart{Type: "output_text", Text: "Echo: hello"})},
		),
	})
	if err != nil {
		t.Fatal(err)
	}
	var compactions []rally.OutputItem
	for _, item := range compacted.Output {
		if item.Type == "compaction" {
			compactions = append(compactions, item)
		}
	}
	if len(compactions) != 1 || compactions[0].EncryptedContent == "" || compacted.Object != "response.compaction" {
		t.Fatalf("output = %+v, object %q, want one compaction item with content", compacted.Output, compacted.Object)
	}

	var input []rally.InputItem
	for _, item := range compacted.Output {
		input = append(input, item)
	}
	input = append(input, userMessage("", "and now"))
	next, err := client.Responses.New(ctx, rally.ResponseNewParams{Model: "test/model", Input: rally.InputItems(input...)})
	if err != nil {
		t.Fatal(err)
	}
	if got := next.OutputText(); got != "Echo: and now" {
		t.Errorf("OutputText() after the compaction = %q, want %q", got, "Echo: and now")
	}
}

// 7. A session's lifecycle: create, get, update, add and remove a
// participant, delete.
func TestSessionLifecycle(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	ctx := context.Background()
	created, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent:        rally.Agent{Model: "test/model", Instructions: "Be brief.", Temperature: rally.Ptr(0.0)},
		Participants: []rally.Participant{{ID: "ann", Name: "Ann", Metadata: map[string]any{"team": "red"}}},
		Budget:       &rally.BudgetParam{Limit: 5},
		Metadata:     map[string]any{"project": "apollo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(created.ID, "sess_") || created.Status != "idle" || created.Budget == nil || created.Budget.Limit != 5 {
		t.Fatalf("created = %+v, want an idle sess_ with a budget of 5", created)
	}
	if created.Agent.Temperature == nil || *created.Agent.Temperature != 0 || created.Agent.Instructions != "Be brief." {
		t.Errorf("agent = %+v, want temperature 0 and its instructions kept", created.Agent)
	}

	got, err := client.Sessions.Get(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != created.ID || len(got.Participants) != 1 || got.Participants[0].Metadata["team"] != "red" || got.Metadata["project"] != "apollo" {
		t.Errorf("got = %+v, want the session as created", got)
	}

	updated, err := client.Sessions.Update(ctx, created.ID, rally.SessionUpdateParams{RemoveBudget: true, Metadata: map[string]any{"project": "gemini"}})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Budget != nil || updated.Metadata["project"] != "gemini" || updated.Events == nil || len(updated.Events) != 0 {
		t.Errorf("updated budget, metadata, events = %+v, %v, %v, want no budget, project gemini and no events", updated.Budget, updated.Metadata, updated.Events)
	}

	put, err := client.Sessions.Participants.Put(ctx, created.ID, "cat", rally.ParticipantPutParams{Name: "Cat", Instructions: "Cat runs ops."})
	if err != nil {
		t.Fatal(err)
	}
	if put.ID != "cat" || put.Name != "Cat" || put.Instructions != "Cat runs ops." || len(put.Events) != 1 || put.Events[0].Type != rally.EventParticipantJoined {
		t.Errorf("put = %+v, want Cat joined with one session.participant.joined event", put)
	}

	removed, err := client.Sessions.Participants.Delete(ctx, created.ID, "cat")
	if err != nil {
		t.Fatal(err)
	}
	if !removed.Deleted || removed.ID != "cat" || len(removed.Events) != 1 || removed.Events[0].Type != rally.EventParticipantLeft {
		t.Errorf("removed = %+v, want cat deleted with one session.participant.left event", removed)
	}
	after, err := client.Sessions.Get(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Participants) != 1 || after.Participants[0].ID != "ann" {
		t.Errorf("participants after the removal = %+v, want only ann", after.Participants)
	}

	deleted, err := client.Sessions.Delete(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !deleted.Deleted || deleted.ID != created.ID {
		t.Errorf("deleted = %+v", deleted)
	}
	_, err = client.Sessions.Get(ctx, created.ID)
	var rerr *rally.Error
	if !errors.As(err, &rerr) || rerr.StatusCode != 404 || rerr.Code != "session_not_found" {
		t.Errorf("Get after Delete = %v, want a 404 session_not_found", err)
	}
}

// 8. A session turn where a participant's MCP tool runs with their token
// (mcp_call with on_behalf_of), then "Result: 5".
func TestSessionMCPToolRunsWithParticipantToken(t *testing.T) {
	t.Parallel()
	client, srv := e2e(t)
	ctx := context.Background()
	session, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent: rally.Agent{Model: "test/model"},
		Participants: []rally.Participant{
			{ID: "ann", Name: "Ann", Tools: []rally.Tool{rally.MCPTool("calc", srv.MCPURL, "tok-ann")}},
			{ID: "bob", Name: "Bob"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(session.Raw), "tok-ann") {
		t.Errorf("the session returned Ann's token: %s", session.Raw)
	}

	post := func(text string) []rally.SessionEvent {
		t.Helper()
		list, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
			rally.MessageEvent{Author: "ann", Content: rally.Text(text), Reply: "always"},
		}})
		if err != nil {
			t.Fatal(err)
		}
		return list.Data
	}

	events := post(`call add {"a":2,"b":3}`)
	call := findItem(events, "mcp_call")
	if call == nil {
		t.Fatalf("events = %s, want an mcp_call", eventTypes(events))
	}
	if call.Name != "add" || call.ServerLabel != "calc" || call.OnBehalfOf == nil || *call.OnBehalfOf != "ann" || call.Credential != "participant" || call.Output.Text != "5" {
		t.Errorf("mcp_call = %s/%s for %v with %q's credential, output %q; want calc/add for ann with the participant's, output 5", call.ServerLabel, call.Name, call.OnBehalfOf, call.Credential, call.Output.Text)
	}
	if got := agentText(events); got != "Result: 5" {
		t.Errorf("the agent said %q, want %q", got, "Result: 5")
	}

	// whoami answers with the bearer token the call carried.
	events = post("call whoami")
	who := findItem(events, "mcp_call")
	if who == nil {
		t.Fatalf("events = %s, want an mcp_call to whoami", eventTypes(events))
	}
	if who.Output.Text != "Bearer tok-ann" {
		t.Errorf("whoami answered %q, want Ann's token, %q", who.Output.Text, "Bearer tok-ann")
	}
}

// 9. A session turn that hands back a function call (requires_action), the
// tool result posted, and the turn completing.
func TestSessionFunctionCallRequiresActionThenCompletes(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	ctx := context.Background()
	session, err := client.Sessions.New(ctx, rally.SessionNewParams{
		Agent:        rally.Agent{Model: "test/model", Tools: []rally.Tool{rally.FunctionTool("lookup", "Looks a term up.", nil)}},
		Participants: roster,
	})
	if err != nil {
		t.Fatal(err)
	}
	first, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
		rally.MessageEvent{Author: "bob", Content: rally.Text(`call lookup {"q":"rally"}`), Reply: "always"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	call := findItem(first.Data, "function_call")
	if call == nil || call.Name != "lookup" || call.Arguments != `{"q":"rally"}` || call.OnBehalfOf == nil || *call.OnBehalfOf != "bob" {
		t.Fatalf("events = %s, want a function_call to lookup for bob", eventTypes(first.Data))
	}
	last := first.Data[len(first.Data)-1]
	if last.Type != rally.EventRequiresAction || len(last.CallIDs) != 1 || last.CallIDs[0].CallID != call.CallID || last.CallIDs[0].ExpiresAt == 0 {
		t.Fatalf("last event = %s %+v, want session.requires_action waiting on %s", last.Type, last.CallIDs, call.CallID)
	}
	waiting, err := client.Sessions.Get(ctx, session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if waiting.Status != "requires_action" {
		t.Errorf("status while waiting = %q, want requires_action", waiting.Status)
	}

	second, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
		rally.ToolResultEvent{CallID: call.CallID, Output: rally.Text("a multi-person API")},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if got := agentText(second.Data); got != "Result: a multi-person API" {
		t.Errorf("the agent said %q, want %q", got, "Result: a multi-person API")
	}
	if !slices.Contains(eventTypes(second.Data), rally.EventTurnCompleted) {
		t.Errorf("events = %s, want session.turn.completed", eventTypes(second.Data))
	}
	done, err := client.Sessions.Get(ctx, session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if done.Status != "idle" {
		t.Errorf("status after the result = %q, want idle", done.Status)
	}
}

// 10. Streamed session events, and listing events after a sequence.
func TestStreamedSessionEventsAndListAfterSequence(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	ctx := context.Background()
	session, err := client.Sessions.New(ctx, rally.SessionNewParams{Agent: rally.Agent{Model: "test/model"}})
	if err != nil {
		t.Fatal(err)
	}
	stream, err := client.Sessions.Events.NewStreaming(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
		rally.MessageEvent{Content: rally.Text("hello stream")},
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var stored []rally.SessionEvent
	var deltas, types []string
	for stream.Next() {
		event := stream.Current()
		types = append(types, event.Type)
		if event.Type == rally.EventTurnOutputTextDelta {
			deltas = append(deltas, event.Delta)
		}
		if event.Sequence > 0 {
			stored = append(stored, event)
		}
	}
	if err := stream.Err(); err != nil {
		t.Fatal(err)
	}
	// The scripted model echoes the speaker tag Rally adds to the message
	// as well (reported against sdk-test-server.ts), so the text is
	// compared with the stored reply and checked by its start.
	joined := strings.Join(deltas, "")
	if len(deltas) != 2 || joined != agentText(stored) || !strings.HasPrefix(joined, "Echo: hello stream") {
		t.Errorf("deltas = %q, want two that join to the stored reply %q", deltas, agentText(stored))
	}
	for _, want := range []string{rally.EventItemAdded, rally.EventTurnCreated, rally.EventTurnCompleted, rally.EventSessionIdle} {
		if !slices.Contains(types, want) {
			t.Errorf("streamed types = %v, want %s among them", types, want)
		}
	}
	if len(stored) < 4 {
		t.Fatalf("stored events = %s, want at least four", eventTypes(stored))
	}

	after := stored[0].Sequence
	page, err := client.Sessions.Events.List(ctx, session.ID, rally.EventListParams{After: rally.Ptr(after)})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Data) != len(stored)-1 || page.Data[0].Sequence != after+1 || page.Data[0].ID != stored[1].ID || page.HasMore {
		t.Errorf("page after %d = %s (has_more %v), want the %d stored events after it", after, eventTypes(page.Data), page.HasMore, len(stored)-1)
	}
	if page.LastSequence != stored[len(stored)-1].Sequence {
		t.Errorf("last_sequence = %d, want %d", page.LastSequence, stored[len(stored)-1].Sequence)
	}

	limited, err := client.Sessions.Events.List(ctx, session.ID, rally.EventListParams{After: rally.Ptr(after), Limit: rally.Ptr[int64](2)})
	if err != nil {
		t.Fatal(err)
	}
	if len(limited.Data) != 2 || !limited.HasMore || limited.LastSequence != after+2 {
		t.Errorf("limited page = %s, has_more %v, last %d; want two events, more to come, last %d", eventTypes(limited.Data), limited.HasMore, limited.LastSequence, after+2)
	}

	var ranged []string
	for event, err := range client.Sessions.Events.All(ctx, session.ID, rally.EventListParams{After: rally.Ptr(after), Limit: rally.Ptr[int64](2)}) {
		if err != nil {
			t.Fatal(err)
		}
		ranged = append(ranged, event.ID)
	}
	var want []string
	for _, event := range stored[1:] {
		want = append(want, event.ID)
	}
	if !slices.Equal(ranged, want) {
		t.Errorf("ranged over the log two at a time = %v, want every stored event after %d: %v", ranged, after, want)
	}
}

// 11. A wrong key raises the error type with status 401; an invalid field
// raises it with param naming the field.
func TestWrongKeyRaises401(t *testing.T) {
	t.Parallel()
	_, srv := e2e(t)
	client, err := rally.NewClient(rally.WithBaseURL(srv.URL), rally.WithAPIKey("rk_wrong"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Responses.New(context.Background(), rally.ResponseNewParams{Model: "test/model", Input: rally.InputText("hello")})
	var rerr *rally.Error
	if !errors.As(err, &rerr) {
		t.Fatalf("err = %v, want a *rally.Error", err)
	}
	if rerr.StatusCode != 401 || rerr.Type != "authentication_error" || rerr.Code != "invalid_api_key" {
		t.Errorf("err = %+v, want 401 authentication_error invalid_api_key", rerr)
	}
	if strings.Contains(err.Error(), "rk_wrong") {
		t.Errorf("the error message holds the API key: %v", err)
	}

	_, err = client.Responses.NewStreaming(context.Background(), rally.ResponseNewParams{Model: "test/model", Input: rally.InputText("hello")})
	if !errors.As(err, &rerr) || rerr.StatusCode != 401 {
		t.Errorf("streaming err = %v, want a 401 before any event", err)
	}
}

func TestInvalidFieldRaisesErrorNamingParam(t *testing.T) {
	t.Parallel()
	client, _ := e2e(t)
	ctx := context.Background()
	_, err := client.Responses.New(ctx, rally.ResponseNewParams{Model: "", Input: rally.InputText("hello")})
	var rerr *rally.Error
	if !errors.As(err, &rerr) || rerr.StatusCode != 400 || rerr.Code != "invalid_field" || rerr.Param != "model" {
		t.Errorf("empty model: err = %v, want 400 invalid_field naming model", err)
	}

	session, err := client.Sessions.New(ctx, rally.SessionNewParams{Agent: rally.Agent{Model: "test/model"}, Participants: roster})
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
		rally.MessageEvent{Author: "zed", Content: rally.Text("hi")},
	}})
	if !errors.As(err, &rerr) || rerr.StatusCode != 400 || rerr.Code != "unknown_participant" || rerr.Param != "events[0].author" {
		t.Errorf("unknown author: err = %v, want 400 unknown_participant naming events[0].author", err)
	}
}

func findItem(events []rally.SessionEvent, itemType string) *rally.OutputItem {
	for _, event := range events {
		if event.Type == rally.EventItemDone && event.Item != nil && event.Item.Type == itemType {
			return event.Item
		}
	}
	return nil
}

// agentText joins the text of the agent's messages among the events.
func agentText(events []rally.SessionEvent) string {
	var text strings.Builder
	for _, event := range events {
		item := event.Item
		if event.Type != rally.EventItemDone || item == nil || item.Type != "message" || item.Role != "assistant" {
			continue
		}
		for _, part := range item.Content.Parts {
			text.WriteString(part.Text)
		}
	}
	return text.String()
}

func eventTypes(events []rally.SessionEvent) []string {
	types := make([]string, len(events))
	for i, event := range events {
		types[i] = event.Type
	}
	return types
}
