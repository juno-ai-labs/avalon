// Package rally is the Go client for Rally, an open source inference and
// agent API for conversations with two or more people and one agent.
//
// Rally has two shapes. The stateless shape, [ResponseService.New], takes
// what OpenAI's Responses API takes plus Rally's participants, authors and
// addressing; the caller holds the transcript and sends it each time. The
// stateful shape, [SessionService], keeps the conversation on the server:
// the caller posts events and reads events back by sequence.
//
//	client, err := rally.NewClient(rally.WithBaseURL("https://rally.example.com"))
//	if err != nil {
//		return err
//	}
//	resp, err := client.Responses.New(ctx, rally.ResponseNewParams{
//		Model: "openai/gpt-5-mini",
//		Input: rally.InputText("Say hello"),
//	})
//	if err != nil {
//		return err
//	}
//	fmt.Println(resp.OutputText())
//
// Every call returns a [*Error] when it fails, whether Rally refused it, a
// stream reported a failure, or the connection broke; use [errors.As] to
// read its status, code and param.
//
// Request types send what the caller wrote: no default is filled in, so the
// server's defaults reach every caller. Fields Rally passes to the model and
// this package does not name go in a request's Extra map. Objects read from
// Rally keep the JSON they were decoded from in Raw, or the fields this
// package does not name in Extra, so a field added to the server later is
// never lost.
//
// Retries and timeouts are off unless set with [WithMaxRetries],
// [WithRetryDelay] and [WithTimeout]. A [Secret], such as an MCP token, is
// written as "[redacted]" everywhere but a request to Rally: printed,
// logged, or encoded with encoding/json. TLS is left to the Go runtime's defaults, which offer
// post-quantum hybrid key exchange (X25519MLKEM768) where the server
// supports it.
package rally
