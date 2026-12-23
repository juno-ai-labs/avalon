# Rally Go SDK

The Go client for Rally, an open source inference and agent API for
conversations with two or more people and one agent. Standard library only;
Go 1.24 or newer.

## Install

```bash
go get github.com/juno-ai-labs/avalon/sdks/go/v2
```

```go
import rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
```

## Configure

A client needs an API key and the base URL of your Rally server. Pass them
as options, or set `RALLY_API_KEY` and `RALLY_BASE_URL`. There is no default
base URL: Rally is self-hosted first, so `NewClient` fails without one.

```go
client, err := rally.NewClient(
	rally.WithBaseURL("https://rally.example.com"),
	rally.WithAPIKey(os.Getenv("RALLY_API_KEY")),
)
```

Retries and timeouts are off unless you set them: a call makes one attempt
and waits as long as its context allows. `rally.WithMaxRetries(n)` retries a
connection failure, a timeout, or a 408, 429 or 5xx answer, honoring
`Retry-After`. Without one, a retry is sent at once unless you set
`rally.WithRetryDelay(initial, max)`, which waits a random time up to a
ceiling that starts at `initial` and doubles with each retry, never past
`max`. `rally.WithTimeout(d)` bounds each attempt. Every option also
works on a single call: `client.Responses.New(ctx, params, rally.WithTimeout(d))`.
TLS is left to Go's defaults, which use post-quantum hybrid key exchange
(X25519MLKEM768) where the server offers it.

## A response

```go
resp, err := client.Responses.New(ctx, rally.ResponseNewParams{
	Model: "openai/gpt-5-mini",
	Input: rally.InputText("Say hello in French."),
})
if err != nil {
	return err
}
fmt.Println(resp.OutputText())
```

The request sends only the fields you set. Fields Rally passes to the model
that the type does not name go in `Extra`:
`Extra: map[string]any{"tool_choice": "required"}`. An optional number that
can be zero is a pointer: `Temperature: rally.Ptr(0.0)`.

## Streaming

```go
stream, err := client.Responses.NewStreaming(ctx, rally.ResponseNewParams{
	Model: "openai/gpt-5-mini",
	Input: rally.InputText("Write a haiku about rain."),
})
if err != nil {
	return err
}
defer stream.Close()
for stream.Next() {
	if event := stream.Current(); event.Type == rally.EventOutputTextDelta {
		fmt.Print(event.Delta)
	}
}
if err := stream.Err(); err != nil {
	return err
}
```

A `response.failed` or `error` event ends the stream with a `*rally.Error`
from `Err`, and so does a response stream that ends before
`response.completed`. Closing the stream early ends the call.

`stream.All()` reads the same stream with `range`. It yields each event with
a nil error, then a failure as the last pair, and closes the stream when the
loop ends, however it ends:

```go
for event, err := range stream.All() {
	if err != nil {
		return err
	}
	if event.Type == rally.EventOutputTextDelta {
		fmt.Print(event.Delta)
	}
}
```

A stream cut short, in the middle of an event or before its final one, wraps
`io.ErrUnexpectedEOF`, so `errors.Is(err, io.ErrUnexpectedEOF)` finds it.

## Several people and one agent

Name the participants, give each message its `Author`, and Rally decides
whether the newest message is for the agent. A tool in a participant's
`Tools` is theirs: the agent may call it only in a turn that acts for them.

```go
params := rally.ResponseNewParams{
	Model: "openai/gpt-5-mini",
	Participants: []rally.Participant{
		{ID: "maya", Name: "Maya", Tools: []rally.Tool{
			rally.FunctionTool("book_flight", "Books a flight on Maya's card.", map[string]any{
				"type":       "object",
				"properties": map[string]any{"to": map[string]any{"type": "string"}},
			}),
		}},
		{ID: "leo", Name: "Leo"},
	},
}
transcript := []rally.InputItem{
	rally.InputMessage{Role: "user", Author: "leo", Content: rally.Text("Maya, are you free Friday?")},
	rally.InputMessage{Role: "user", Author: "maya", Content: rally.Text("Yes. Agent, book me a flight to Lisbon.")},
}
params.Input = rally.InputItems(transcript...)
resp, err := client.Responses.New(ctx, params)
if err != nil {
	return err
}

// Send everything Rally returned back with the next request; answer each
// function call with its output.
for _, item := range resp.Output {
	transcript = append(transcript, item)
	switch item.Type {
	case rally.ItemNoReply:
		fmt.Println("The message was for the people, not the agent.")
	case rally.ItemRefusedCall:
		fmt.Println("Refused:", item.Message)
	case rally.ItemFunctionCall:
		fmt.Printf("%s(%s)", item.Name, item.Arguments)
		if item.OnBehalfOf != nil { // nil when the call acted for no one
			fmt.Print(" for ", *item.OnBehalfOf)
		}
		fmt.Println()
		transcript = append(transcript, rally.FunctionCallOutput{CallID: item.CallID, Output: rally.Text(`{"booked":true}`)})
	}
}
params.Input = rally.InputItems(transcript...)
resp, err = client.Responses.New(ctx, params)
```

An item read from Rally keeps in `Extra` every field its typed fields would
not send back: fields this package does not name, and an `on_behalf_of` Rally
sent as `null` for a call made for no one. So it can be sent back as it is,
and a field you change on it is sent as changed. To build such a call
yourself, set `Extra: map[string]any{"on_behalf_of": nil}`. `client.Responses.Compact` turns a long transcript into one
`compaction` item followed by the newest messages; send its `Output` as the
next input.

## Sessions

A session keeps the conversation on the server. MCP tools run inside Rally
with their owner's token; function tools are handed to you and the turn
waits for the result.

```go
session, err := client.Sessions.New(ctx, rally.SessionNewParams{
	Agent: rally.Agent{
		Model: "openai/gpt-5-mini",
		Tools: []rally.Tool{rally.FunctionTool("lookup_order", "Finds an order by id.", nil)},
	},
	Participants: []rally.Participant{
		{ID: "maya", Name: "Maya", Tools: []rally.Tool{
			// Runs inside Rally with Maya's token, only in turns that act for her.
			rally.MCPTool("calendar", "https://mcp.example.com/calendar", rally.Secret(os.Getenv("MAYA_CALENDAR_TOKEN"))),
		}},
		{ID: "leo", Name: "Leo"},
	},
})
if err != nil {
	return err
}

list, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
	rally.MessageEvent{Author: "leo", Content: rally.Text("Where is order 42?")},
}})
if err != nil {
	return err
}
for _, event := range list.Data {
	// The turn hands function calls to you and waits for their results.
	if event.Type == rally.EventItemDone && event.Item.Type == rally.ItemFunctionCall {
		_, err := client.Sessions.Events.New(ctx, session.ID, rally.EventNewParams{Events: []rally.ClientEvent{
			rally.ToolResultEvent{CallID: event.Item.CallID, Output: rally.Text(`{"status":"shipped"}`)},
		}})
		if err != nil {
			return err
		}
	}
}

// Read the log from any sequence on, to its end.
for event, err := range client.Sessions.Events.All(ctx, session.ID, rally.EventListParams{After: rally.Ptr[int64](0)}) {
	if err != nil {
		return err
	}
	fmt.Println(event.Sequence, event.Type)
}
```

`Events.All` asks for each next page as the loop reaches it, and stops asking
when the loop ends. `Events.List` returns one page, with `Data`,
`LastSequence` and `HasMore`. A session's `Status` is one of the
`rally.SessionStatus...` constants, and an item's `Type` one of the
`rally.Item...` constants.

`client.Sessions.Events.NewStreaming` posts the same events and streams the
turn as it runs, text deltas included. `client.Sessions.Get`, `Update` and
`Delete` manage the session; `client.Sessions.Participants.Put` and `Delete`
change who is in it. A `rally.Secret` is `[redacted]` everywhere but the
request to Rally: with every `fmt` verb, in `log/slog`, and in JSON, so
`json.Marshal` of the params, or a `slog.JSONHandler` logging them, does not
show the token. A request sends it with its value wherever it sits, an
`Extra` value such as `[]any{tool}` included; a request whose `Extra` holds
a secret inside a struct of your own fails before it is sent, rather than
sending `[redacted]` as the token. Rally never returns a token once stored.

## Errors

Every failure is a `*rally.Error`: a non-2xx answer, a failed stream, or a
connection that never reached Rally (`StatusCode` 0, the cause in `Err`).
`errors.Is` and `errors.As` see through it to the cause: a deadline is
`context.DeadlineExceeded`, and a stream cut short is `io.ErrUnexpectedEOF`.

```go
_, err = client.Responses.New(ctx, rally.ResponseNewParams{Model: ""})
var rerr *rally.Error
if errors.As(err, &rerr) {
	fmt.Println(rerr.StatusCode, rerr.Code, rerr.Param) // 400 invalid_field model
}
```

Error messages never hold the API key, an MCP token or the request body, so
they are safe to log.

## Upgrading from 1.x

- The import path ends in `/v2`:
  `github.com/juno-ai-labs/avalon/sdks/go/v2`. `go get -u` does not cross a
  major version, so change the import and run `go mod tidy`.
- The text of a cut stream's error now ends with `: unexpected EOF`. Match it
  with `errors.Is(err, io.ErrUnexpectedEOF)`, not by its text.

## Development

```bash
cd sdks/go
gofmt -l .
go vet ./...
go test ./...
```

The end-to-end tests start the real server with
`pnpm --filter @rally/server sdk-test-server` from the repository root, so
they need the repository's Node setup and Postgres (see
`docs/dev-environment.md`). Without `pnpm` on `PATH` they are skipped.

## License

MIT. See [`LICENSE`](LICENSE).
