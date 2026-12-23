package rally_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

// recorded is one request a test server received.
type recorded struct {
	method, uri string
	header      http.Header
	body        string
}

// fakeRally answers each request with the next of answers, recording what
// it received. It stands in for Rally where a real server cannot produce
// the case: a 503, a slow answer, a broken stream.
type fakeRally struct {
	*httptest.Server
	mu       sync.Mutex
	requests []recorded
}

func newFakeRally(t *testing.T, answers ...http.HandlerFunc) *fakeRally {
	t.Helper()
	f := &fakeRally{}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		n := len(f.requests)
		f.requests = append(f.requests, recorded{method: r.Method, uri: r.RequestURI, header: r.Header.Clone(), body: string(body)})
		f.mu.Unlock()
		answers[min(n, len(answers)-1)](w, r)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeRally) client(t *testing.T, opts ...rally.Option) *rally.Client {
	t.Helper()
	client, err := rally.NewClient(append([]rally.Option{rally.WithBaseURL(f.URL), rally.WithAPIKey("rk_unit_secret")}, opts...)...)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func answer(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}
}

func sse(frames ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for _, frame := range frames {
			_, _ = io.WriteString(w, frame)
			w.(http.Flusher).Flush()
		}
	}
}

const okResponse = `{"id":"resp_1","object":"response","status":"completed","model":"m","output":[{"type":"message","id":"msg_1","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Hi ","annotations":[]},{"type":"output_text","text":"there","annotations":[]}]},{"type":"function_call","call_id":"c1","name":"f","arguments":"{}"},{"type":"message","role":"assistant","content":[{"type":"output_text","text":"!"}]}]}`

func TestNewClientNeedsAKeyAndABaseURL(t *testing.T) {
	t.Setenv("RALLY_API_KEY", "")
	t.Setenv("RALLY_BASE_URL", "")
	cases := []struct {
		opts []rally.Option
		want string
	}{
		{[]rally.Option{rally.WithBaseURL("https://rally.example.com")}, "rally: no API key: pass rally.WithAPIKey to rally.NewClient, or set the RALLY_API_KEY environment variable"},
		{[]rally.Option{rally.WithAPIKey("k")}, "rally: no base URL: pass rally.WithBaseURL to rally.NewClient, or set the RALLY_BASE_URL environment variable"},
		{[]rally.Option{rally.WithAPIKey("k"), rally.WithBaseURL("rally.example.com")}, "rally: the base URL is not an http or https URL with a host"},
		{[]rally.Option{rally.WithAPIKey("k"), rally.WithBaseURL("ftp://rally.example.com")}, "rally: the base URL is not an http or https URL with a host"},
	}
	for _, c := range cases {
		client, err := rally.NewClient(c.opts...)
		if client != nil || err == nil || err.Error() != c.want {
			t.Errorf("NewClient = %v, %v; want the error %q", client, err, c.want)
		}
	}
}

func TestNewClientReadsTheEnvironment(t *testing.T) {
	f := newFakeRally(t, answer(200, okResponse))
	t.Setenv("RALLY_API_KEY", " rk_from_env ")
	t.Setenv("RALLY_BASE_URL", f.URL+"/")
	client, err := rally.NewClient()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Responses.New(context.Background(), rally.ResponseNewParams{Model: "m"}); err != nil {
		t.Fatal(err)
	}
	got := f.requests[0]
	if got.uri != "/v1/responses" || got.header.Get("Authorization") != "Bearer rk_from_env" {
		t.Errorf("request = %s with %q, want /v1/responses with the key from the environment", got.uri, got.header.Get("Authorization"))
	}
}

func TestRequestsCarryTheirHeadersAndAPathPrefix(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"id":"sess/1","object":"session","status":"idle","agent":{"model":"m"}}`))
	client, err := rally.NewClient(rally.WithBaseURL(f.URL+"/rally/"), rally.WithAPIKey("rk_unit_secret"), rally.WithHeader("X-Team", "red"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Sessions.Get(context.Background(), "sess/1", rally.WithHeader("X-Team", "blue")); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Sessions.Get(context.Background(), "sess 2"); err != nil {
		t.Fatal(err)
	}
	first, second := f.requests[0], f.requests[1]
	if first.method != "GET" || first.uri != "/rally/v1/sessions/sess%2F1" || second.uri != "/rally/v1/sessions/sess%202" {
		t.Errorf("requests = %s %s, %s", first.method, first.uri, second.uri)
	}
	if first.header.Get("X-Team") != "blue" || second.header.Get("X-Team") != "red" {
		t.Errorf("X-Team = %q then %q, want the call's blue then the client's red", first.header.Get("X-Team"), second.header.Get("X-Team"))
	}
	if first.header.Get("Accept") != "application/json" || first.header.Get("Content-Type") != "" || first.body != "" {
		t.Errorf("a GET sent Accept %q, Content-Type %q and body %q", first.header.Get("Accept"), first.header.Get("Content-Type"), first.body)
	}
	// The prefix only, so a release changes version.go and nothing else.
	if ua := second.header.Get("User-Agent"); !strings.HasPrefix(ua, "rally-sdk-go/2.") {
		t.Errorf("User-Agent = %q, want rally-sdk-go/ and a version", ua)
	}
}

func TestRequestBodySendsWhatTheCallerWrote(t *testing.T) {
	f := newFakeRally(t, answer(200, okResponse))
	client := f.client(t)
	_, err := client.Responses.New(context.Background(), rally.ResponseNewParams{
		Model:        "m",
		Input:        rally.InputItems(rally.InputMessage{Role: "user", Author: "ann", Content: rally.Text("")}),
		Participants: []rally.Participant{},
		Temperature:  rally.Ptr(0.0),
		Tools:        []rally.Tool{rally.FunctionTool("f", "", nil)},
		Extra:        map[string]any{"tool_choice": "required", "temperature": 0.5},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"input":[{"type":"message","role":"user","author":"ann","content":""}],"model":"m","participants":[],"temperature":0.5,"tool_choice":"required","tools":[{"type":"function","name":"f"}]}`
	if got := f.requests[0].body; got != want {
		t.Errorf("body = %s\nwant   %s", got, want)
	}
	if ct := f.requests[0].header.Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q", ct)
	}
}

func TestEmptyParamsSendOnlyTheRequiredFields(t *testing.T) {
	f := newFakeRally(t, answer(200, okResponse))
	client := f.client(t)
	if _, err := client.Responses.New(context.Background(), rally.ResponseNewParams{}); err != nil {
		t.Fatal(err)
	}
	if got := f.requests[0].body; got != `{"model":""}` {
		t.Errorf("body = %s, want only the model", got)
	}
}

func TestOutputTextJoinsTheTextOfEveryMessage(t *testing.T) {
	f := newFakeRally(t, answer(200, okResponse))
	resp, err := f.client(t).Responses.New(context.Background(), rally.ResponseNewParams{Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	if got := resp.OutputText(); got != "Hi there!" {
		t.Errorf("OutputText() = %q, want %q", got, "Hi there!")
	}
}

func TestAnErrorAnswerBecomesAnError(t *testing.T) {
	f := newFakeRally(t, answer(400, `{"error":{"type":"invalid_request_error","code":"invalid_field","param":"input[0].author","message":"input[0].author: is not one of the request's participants."}}`))
	_, err := f.client(t).Responses.New(context.Background(), rally.ResponseNewParams{Model: "m"})
	var rerr *rally.Error
	if !errors.As(err, &rerr) {
		t.Fatalf("err = %v, want a *rally.Error", err)
	}
	if rerr.StatusCode != 400 || rerr.Code != "invalid_field" || rerr.Param != "input[0].author" || rerr.Type != "invalid_request_error" {
		t.Errorf("err = %+v", rerr)
	}
	if len(f.requests) != 1 {
		t.Errorf("a 400 was tried %d times, want once", len(f.requests))
	}
}

func TestRetriesAreOffUnlessSet(t *testing.T) {
	f := newFakeRally(t, answer(503, `{"error":{"type":"api_error","code":"overloaded","message":"Try later."}}`), answer(200, okResponse))
	_, err := f.client(t).Responses.New(context.Background(), rally.ResponseNewParams{Model: "m"})
	var rerr *rally.Error
	if !errors.As(err, &rerr) || rerr.StatusCode != 503 || rerr.Code != "overloaded" {
		t.Errorf("err = %v, want the 503", err)
	}
	if len(f.requests) != 1 {
		t.Errorf("attempts = %d, want 1", len(f.requests))
	}
}

func TestCreatingASessionIsNeverRetried(t *testing.T) {
	f := newFakeRally(t, answer(503, `{"error":{"type":"api_error","code":"overloaded","message":"Try later."}}`), answer(200, `{"id":"sess_1","object":"session"}`))
	_, err := f.client(t, rally.WithMaxRetries(2)).Sessions.New(context.Background(), rally.SessionNewParams{Agent: rally.Agent{Model: "m"}})
	var rerr *rally.Error
	if !errors.As(err, &rerr) || rerr.StatusCode != 503 {
		t.Errorf("err = %v, want the 503", err)
	}
	if len(f.requests) != 1 {
		t.Errorf("attempts = %d, want 1", len(f.requests))
	}
}

func TestRetriesTryAgainAfterA5xx(t *testing.T) {
	f := newFakeRally(t, answer(503, `{}`), answer(429, `{}`), answer(200, okResponse))
	resp, err := f.client(t, rally.WithMaxRetries(2)).Responses.New(context.Background(), rally.ResponseNewParams{Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	if resp.ID != "resp_1" || len(f.requests) != 3 {
		t.Errorf("resp %q after %d attempts, want resp_1 after 3", resp.ID, len(f.requests))
	}
}

func TestRetriedEventPostsCarryOneClientID(t *testing.T) {
	f := newFakeRally(t, answer(502, `{}`), answer(200, `{"object":"list","data":[]}`))
	events := []rally.ClientEvent{
		rally.MessageEvent{Author: "ann", Content: rally.Text("hi")},
		rally.ToolResultEvent{ID: "mine", CallID: "c1", Output: rally.Text("ok")},
	}
	_, err := f.client(t, rally.WithMaxRetries(1)).Sessions.Events.New(context.Background(), "sess_1", rally.EventNewParams{Events: events})
	if err != nil {
		t.Fatal(err)
	}
	type posted struct {
		Events []struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		} `json:"events"`
	}
	var first, second posted
	if err := json.Unmarshal([]byte(f.requests[0].body), &first); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(f.requests[1].body), &second); err != nil {
		t.Fatal(err)
	}
	if len(first.Events[0].ID) != 36 || first.Events[0].ID != second.Events[0].ID {
		t.Errorf("message ids = %q then %q, want one generated UUID on both attempts", first.Events[0].ID, second.Events[0].ID)
	}
	if first.Events[1].ID != "mine" || first.Events[1].Type != "session.input.tool_result" {
		t.Errorf("second event = %+v, want the caller's own id kept", first.Events[1])
	}
	if events[0].(rally.MessageEvent).ID != "" {
		t.Errorf("the caller's event was changed")
	}
}

func TestEventPostsWithoutRetriesSendNoGeneratedID(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"object":"list","data":[]}`))
	_, err := f.client(t).Sessions.Events.New(context.Background(), "sess_1", rally.EventNewParams{Events: []rally.ClientEvent{
		rally.RespondEvent{}, rally.CancelEvent{TurnID: "turn_1"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"events":[{"type":"session.input.respond"},{"type":"session.input.cancel","turn_id":"turn_1"}]}`
	if got := f.requests[0].body; got != want {
		t.Errorf("body = %s, want %s", got, want)
	}
}

func TestTimeoutEndsAnAttemptThatHangs(t *testing.T) {
	f := newFakeRally(t, func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
	_, err := f.client(t, rally.WithTimeout(50*time.Millisecond)).Responses.New(context.Background(), rally.ResponseNewParams{Model: "m"})
	var rerr *rally.Error
	if !errors.As(err, &rerr) || rerr.StatusCode != 0 || !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v, want a *rally.Error with no status wrapping context.DeadlineExceeded", err)
	}
	if rerr != nil && rerr.Message != "Rally did not answer within 50ms" {
		t.Errorf("message = %q", rerr.Message)
	}
}

func TestACancelledContextIsNotRetried(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	f := newFakeRally(t, func(w http.ResponseWriter, r *http.Request) { cancel(); <-r.Context().Done() })
	_, err := f.client(t, rally.WithMaxRetries(3)).Responses.New(ctx, rally.ResponseNewParams{Model: "m"})
	if !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v, want it to wrap context.Canceled", err)
	}
	if len(f.requests) != 1 {
		t.Errorf("attempts = %d, want 1", len(f.requests))
	}
}

func TestAConnectionFailureHasNoStatus(t *testing.T) {
	f := newFakeRally(t, answer(200, okResponse))
	client := f.client(t)
	f.Close()
	_, err := client.Responses.New(context.Background(), rally.ResponseNewParams{Model: "m"})
	var rerr *rally.Error
	var uerr *url.Error
	if !errors.As(err, &rerr) || rerr.StatusCode != 0 || rerr.Message != "the connection to Rally failed" || !errors.As(err, &uerr) {
		t.Errorf("err = %v, want a *rally.Error with no status wrapping the *url.Error", err)
	}
}

func TestSecretsStayOutOfPrintedValuesAndErrors(t *testing.T) {
	f := newFakeRally(t, answer(401, `{"error":{"type":"authentication_error","code":"invalid_api_key","param":null,"message":"The API key is missing or not valid."}}`))
	client := f.client(t)
	tool := rally.MCPTool("calc", "https://mcp.example.com", "tok_mcp_secret")
	tool.Headers = map[string]rally.Secret{"X-Api-Key": "hdr_secret"}
	params := rally.SessionNewParams{
		Agent:        rally.Agent{Model: "m", Tools: []rally.Tool{tool}},
		Participants: []rally.Participant{{ID: "ann", Name: "Ann", Tools: []rally.Tool{tool}}},
	}
	_, err := client.Sessions.New(context.Background(), params)
	var logged strings.Builder
	slog.New(slog.NewTextHandler(&logged, nil)).Info("tool", "tool", tool, "token", tool.Authorization, "params", params)
	// The JSON handler encodes a struct with json.Marshal.
	slog.New(slog.NewJSONHandler(&logged, nil)).Info("tool", "tool", tool, "token", tool.Authorization, "params", params)
	marshaled, jsonErr := json.Marshal(params)
	if jsonErr != nil {
		t.Fatal(jsonErr)
	}
	printed := fmt.Sprintf("%v %+v %#v %s %q %v %+v %#v", client, client, client, tool.Authorization, tool.Authorization, tool, tool, tool) + err.Error() + logged.String() + string(marshaled)
	for _, secret := range []string{"rk_unit_secret", "tok_mcp_secret", "hdr_secret"} {
		if strings.Contains(printed, secret) {
			t.Errorf("%s was printed: %s", secret, printed)
		}
	}
	// The wire still carries them, for the agent's tool and Ann's.
	if body := f.requests[0].body; strings.Count(body, `"authorization":"tok_mcp_secret"`) != 2 || strings.Count(body, `"X-Api-Key":"hdr_secret"`) != 2 || strings.Contains(body, "redacted") {
		t.Errorf("body = %s, want the token and header sent for both tools", body)
	}
	if !strings.Contains(string(marshaled), `"authorization":"[redacted]"`) {
		t.Errorf("json.Marshal = %s, want the token written as [redacted]", marshaled)
	}
}

func TestSecretsInExtraAreSentInAnyShape(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"id":"sess_1","object":"session"}`))
	client := f.client(t)
	tool := rally.MCPTool("cal", "https://mcp.example.com", "tok_in_extra")
	tool.Headers = map[string]rally.Secret{"X-Api-Key": "hdr_in_extra"}
	shapes := map[string]rally.SessionNewParams{
		"[]any":   {Agent: rally.Agent{Model: "m", Extra: map[string]any{"tools": []any{tool}}}},
		"[]*Tool": {Agent: rally.Agent{Model: "m", Extra: map[string]any{"tools": []*rally.Tool{&tool}}}},
		"[]map[string]any": {Agent: rally.Agent{Model: "m"}, Extra: map[string]any{
			"participants": []map[string]any{{"id": "ann", "tools": []rally.Tool{tool}}},
		}},
	}
	for name, params := range shapes {
		before := len(f.requests)
		if _, err := client.Sessions.New(context.Background(), params); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		body := f.requests[before].body
		if !strings.Contains(body, `"authorization":"tok_in_extra"`) || !strings.Contains(body, `"X-Api-Key":"hdr_in_extra"`) || strings.Contains(body, "redacted") {
			t.Errorf("%s: body = %s, want the token and header sent with their values", name, body)
		}
	}
}

func TestASecretInACallersOwnStructIsRefusedNotRedacted(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"id":"sess_1","object":"session"}`))
	client := f.client(t)
	type roster struct {
		ID    string       `json:"id"`
		Tools []rally.Tool `json:"tools"`
	}
	tool := rally.MCPTool("cal", "https://mcp.example.com", "tok_in_struct")
	params := rally.SessionNewParams{Agent: rally.Agent{Model: "m"}, Extra: map[string]any{"participants": []roster{{ID: "ann", Tools: []rally.Tool{tool}}}}}
	_, err := client.Sessions.New(context.Background(), params)
	if err == nil || !strings.Contains(err.Error(), "rally.Secret inside a rally_test.roster") || strings.Contains(err.Error(), "tok_in_struct") {
		t.Errorf("err = %v, want the struct refused without its token", err)
	}
	if len(f.requests) != 0 {
		t.Errorf("sent %d requests, want none: %s", len(f.requests), f.requests[0].body)
	}
}

func TestUpdateCanRemoveTheBudget(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"id":"s","object":"session","budget":null}`))
	client := f.client(t)
	_, err := client.Sessions.Update(context.Background(), "s", rally.SessionUpdateParams{RemoveBudget: true, Metadata: map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.requests[0].body; got != `{"budget":null,"metadata":{}}` {
		t.Errorf("body = %s", got)
	}
}

func TestUpdateReadsTheEventsItStored(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"id":"s","object":"session","status":"in_progress","budget":{"limit":3,"used":1},"events":[{"id":"evt_1","sequence":4,"type":"session.turn.created","turn_id":"t1"}]}`))
	client := f.client(t)
	updated, err := client.Sessions.Update(context.Background(), "s", rally.SessionUpdateParams{Budget: &rally.BudgetParam{Limit: 3}})
	if err != nil {
		t.Fatal(err)
	}
	if updated.ID != "s" || updated.Status != "in_progress" || updated.Budget == nil || updated.Budget.Limit != 3 ||
		len(updated.Events) != 1 || updated.Events[0].Type != rally.EventTurnCreated || updated.Events[0].TurnID != "t1" {
		t.Errorf("updated = %+v, want session s in progress with one session.turn.created event", updated)
	}
}

func TestAnswersKeepFieldsThisPackageDoesNotName(t *testing.T) {
	f := newFakeRally(t,
		answer(200, `{"object":"list","data":[],"last_sequence":3,"has_more":false,"next":"later"}`),
		answer(200, `{"object":"list","data":[],"next":"later"}`),
		answer(200, `{"id":"s","object":"session.deleted","deleted":true,"next":"later"}`),
		answer(200, `{"id":"ann","object":"participant.deleted","deleted":true,"events":[],"next":"later"}`),
		answer(200, `{"id":"ann","object":"participant","name":"Ann","events":[],"next":"later"}`))
	client := f.client(t)
	ctx := context.Background()
	page, err := client.Sessions.Events.List(ctx, "s", rally.EventListParams{})
	if err != nil {
		t.Fatal(err)
	}
	list, err := client.Sessions.Events.New(ctx, "s", rally.EventNewParams{Events: []rally.ClientEvent{rally.MessageEvent{Content: rally.Text("hi")}}})
	if err != nil {
		t.Fatal(err)
	}
	deleted, err := client.Sessions.Delete(ctx, "s")
	if err != nil {
		t.Fatal(err)
	}
	left, err := client.Sessions.Participants.Delete(ctx, "s", "ann")
	if err != nil {
		t.Fatal(err)
	}
	put, err := client.Sessions.Participants.Put(ctx, "s", "ann", rally.ParticipantPutParams{Name: "Ann"})
	if err != nil {
		t.Fatal(err)
	}
	for name, raw := range map[string]json.RawMessage{"page": page.Raw, "list": list.Raw, "session deleted": deleted.Raw, "participant deleted": left.Raw, "participant put": put.Raw} {
		var fields struct {
			Next string `json:"next"`
		}
		if err := json.Unmarshal(raw, &fields); err != nil || fields.Next != "later" {
			t.Errorf("%s: Raw = %s, want it to keep next", name, raw)
		}
	}
	if page.LastSequence != 3 || !deleted.Deleted || put.Name != "Ann" {
		t.Errorf("page, deleted, put = %+v, %+v, %+v", page, deleted, put)
	}
}

func TestEventListSendsItsQuery(t *testing.T) {
	f := newFakeRally(t, answer(200, `{"object":"list","data":[],"last_sequence":0,"has_more":false}`))
	client := f.client(t)
	ctx := context.Background()
	if _, err := client.Sessions.Events.List(ctx, "s", rally.EventListParams{}); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Sessions.Events.List(ctx, "s", rally.EventListParams{After: rally.Ptr[int64](0), Limit: rally.Ptr[int64](10)}); err != nil {
		t.Fatal(err)
	}
	if f.requests[0].uri != "/v1/sessions/s/events" || f.requests[1].uri != "/v1/sessions/s/events?after=0&limit=10" {
		t.Errorf("uris = %s, %s", f.requests[0].uri, f.requests[1].uri)
	}
}

// eventLog serves five stored events, two at a time unless the request
// asks otherwise, and fails any page after failAfter when it is set.
func eventLog(failAfter int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		after, limit := 0, 2
		_, _ = fmt.Sscan(r.URL.Query().Get("after"), &after)
		_, _ = fmt.Sscan(r.URL.Query().Get("limit"), &limit)
		if failAfter > 0 && after >= failAfter {
			answer(404, `{"error":{"code":"session_not_found","message":"No such session."}}`)(w, r)
			return
		}
		var data []string
		last := after
		for sequence := after + 1; sequence <= 5 && len(data) < limit; sequence++ {
			data = append(data, fmt.Sprintf(`{"type":"session.idle","id":"evt_%d","sequence":%d}`, sequence, sequence))
			last = sequence
		}
		answer(200, fmt.Sprintf(`{"object":"list","data":[%s],"last_sequence":%d,"has_more":%t}`, strings.Join(data, ","), last, last < 5))(w, r)
	}
}

func TestEventsAllReadsToTheEndOfTheLogAPageAtATime(t *testing.T) {
	f := newFakeRally(t, eventLog(0))
	var sequences []int64
	for event, err := range f.client(t).Sessions.Events.All(context.Background(), "s", rally.EventListParams{After: rally.Ptr[int64](1), Limit: rally.Ptr[int64](2)}, rally.WithHeader("X-Trace", "abc")) {
		if err != nil {
			t.Fatal(err)
		}
		sequences = append(sequences, event.Sequence)
	}
	if fmt.Sprint(sequences) != "[2 3 4 5]" {
		t.Errorf("sequences = %v, want [2 3 4 5]", sequences)
	}
	var uris []string
	for _, request := range f.requests {
		uris = append(uris, request.uri+" "+request.header.Get("X-Trace"))
	}
	if fmt.Sprint(uris) != "[/v1/sessions/s/events?after=1&limit=2 abc /v1/sessions/s/events?after=3&limit=2 abc]" {
		t.Errorf("requests = %v", uris)
	}
}

func TestEventsAllStartsOverEachTimeItIsRanged(t *testing.T) {
	f := newFakeRally(t, eventLog(0))
	all := f.client(t).Sessions.Events.All(context.Background(), "s", rally.EventListParams{After: rally.Ptr[int64](1), Limit: rally.Ptr[int64](2)})
	var passes [2][]int64
	for pass := range passes {
		for event, err := range all {
			if err != nil {
				t.Fatal(err)
			}
			passes[pass] = append(passes[pass], event.Sequence)
		}
	}
	if fmt.Sprint(passes) != "[[2 3 4 5] [2 3 4 5]]" {
		t.Errorf("two passes over one iterator = %v, want [[2 3 4 5] [2 3 4 5]]", passes)
	}
}

func TestEventsAllEndsOnAnEmptyPageThatSaysThereIsMore(t *testing.T) {
	f := newFakeRally(t, eventLog(0))
	yielded := 0
	for _, err := range f.client(t).Sessions.Events.All(context.Background(), "s", rally.EventListParams{Limit: rally.Ptr[int64](0)}) {
		if err != nil {
			t.Fatal(err)
		}
		yielded++
	}
	if yielded != 0 || len(f.requests) != 1 {
		t.Errorf("events = %d, requests = %d; want no events from one request", yielded, len(f.requests))
	}
}

func TestEventsAllFetchesAPageOnlyWhenTheLoopReachesIt(t *testing.T) {
	f := newFakeRally(t, eventLog(0))
	for event, err := range f.client(t).Sessions.Events.All(context.Background(), "s", rally.EventListParams{}) {
		if err != nil {
			t.Fatal(err)
		}
		if event.Sequence == 2 {
			break
		}
	}
	if len(f.requests) != 1 {
		t.Errorf("requests = %d, want only the first page", len(f.requests))
	}
}

func TestEventsAllYieldsALaterPagesErrorAfterTheEventsBeforeIt(t *testing.T) {
	f := newFakeRally(t, eventLog(2))
	var sequences []int64
	var failed error
	for event, err := range f.client(t).Sessions.Events.All(context.Background(), "s", rally.EventListParams{}) {
		if err != nil {
			failed = err
			continue
		}
		sequences = append(sequences, event.Sequence)
	}
	var rerr *rally.Error
	if fmt.Sprint(sequences) != "[1 2]" || !errors.As(failed, &rerr) || rerr.StatusCode != 404 || rerr.Code != "session_not_found" {
		t.Errorf("sequences = %v, err = %v; want [1 2] then a 404 session_not_found", sequences, failed)
	}
}
