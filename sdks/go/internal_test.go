package rally

import (
	"context"
	"errors"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestErrorFromResponseReadsRallysEnvelope(t *testing.T) {
	err := errorFromResponse(400, []byte(`{"error":{"type":"invalid_request_error","code":"invalid_field","param":"participants[1].id","message":"participants[1].id: appears twice in the roster."}}`))
	want := Error{StatusCode: 400, Type: "invalid_request_error", Code: "invalid_field", Param: "participants[1].id", Message: "participants[1].id: appears twice in the roster."}
	if *err != want {
		t.Errorf("err = %+v, want %+v", *err, want)
	}
	if got := err.Error(); got != `rally: 400 invalid_field: participants[1].id: appears twice in the roster. (param "participants[1].id")` {
		t.Errorf("Error() = %q", got)
	}
}

func TestErrorFromResponseWithNullParam(t *testing.T) {
	err := errorFromResponse(401, []byte(`{"error":{"type":"authentication_error","code":"invalid_api_key","param":null,"message":"The API key is missing or not valid."}}`))
	if err.Param != "" || err.Code != "invalid_api_key" {
		t.Errorf("err = %+v", err)
	}
	if got := err.Error(); got != "rally: 401 invalid_api_key: The API key is missing or not valid." {
		t.Errorf("Error() = %q", got)
	}
}

func TestErrorFromResponseWithoutAnEnvelope(t *testing.T) {
	for _, body := range []string{"<html>Bad Gateway</html>", "", `{"message":"no envelope"}`} {
		err := errorFromResponse(502, []byte(body))
		if *err != (Error{StatusCode: 502, Message: "Rally answered 502 without an error body."}) {
			t.Errorf("body %q: err = %+v", body, *err)
		}
	}
}

func TestErrorWrapsItsCause(t *testing.T) {
	cause := errors.New("dial tcp: connection refused")
	err := error(&Error{Message: "the connection to Rally failed", Err: cause})
	if !errors.Is(err, cause) {
		t.Errorf("errors.Is did not find the cause")
	}
	if got := err.Error(); got != "rally: the connection to Rally failed: dial tcp: connection refused" {
		t.Errorf("Error() = %q", got)
	}
}

func TestRetryAfterHeader(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	cases := map[string]time.Duration{
		"":                              0,
		"2":                             2 * time.Second,
		"0.5":                           500 * time.Millisecond,
		"-3":                            0,
		"NaN":                           0,
		"soon":                          0,
		"Thu, 17 Dec 2026 12:00:30 GMT": 30 * time.Second,
		"Thu, 17 Dec 2026 11:00:00 GMT": 0,
	}
	for value, want := range cases {
		h := http.Header{}
		if value != "" {
			h.Set("Retry-After", value)
		}
		if got := retryAfterHeader(h, now); got != want {
			t.Errorf("Retry-After %q = %v, want %v", value, got, want)
		}
	}
}

func TestRouteEscapesEachIDAsOneSegment(t *testing.T) {
	got := route("/v1/sessions/", "sess/../x?y", "/participants/", "a b#c")
	if want := "/v1/sessions/sess%2F..%2Fx%3Fy/participants/a%20b%23c"; got != want {
		t.Errorf("route = %q, want %q", got, want)
	}
}

func TestBackoffDoublesUpToItsMaximum(t *testing.T) {
	c := &config{retryDelay: 100 * time.Millisecond, retryDelayMax: time.Second}
	highest := func(n int64) int64 { return n - 1 }
	want := []time.Duration{100 * time.Millisecond, 200 * time.Millisecond, 400 * time.Millisecond, 800 * time.Millisecond, time.Second, time.Second}
	for attempt, w := range want {
		if got := c.backoff(attempt, highest); got != w {
			t.Errorf("attempt %d: backoff = %v, want %v", attempt, got, w)
		}
	}
	if got := c.backoff(200, highest); got != time.Second {
		t.Errorf("attempt 200: backoff = %v, want the 1s maximum", got)
	}
	if got := c.backoff(3, func(int64) int64 { return 0 }); got != 0 {
		t.Errorf("lowest draw: backoff = %v, want 0", got)
	}
	if got := (&config{}).backoff(3, highest); got != 0 {
		t.Errorf("no retry delay set: backoff = %v, want 0", got)
	}
}

func TestARetryWithoutRetryAfterWaitsTheBackoff(t *testing.T) {
	jitter = func(n int64) int64 { return n - 1 }
	t.Cleanup(func() { jitter = rand.Int64N })
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts++
		if attempts == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = io.WriteString(w, `{"id":"resp_1","object":"response","output":[]}`)
	}))
	t.Cleanup(server.Close)
	cfg := &config{apiKey: "k", baseURL: server.URL, httpClient: http.DefaultClient, headers: http.Header{}, maxRetries: 1, retryDelay: 150 * time.Millisecond, retryDelayMax: time.Second}
	started := time.Now()
	if _, err := cfg.send(context.Background(), request{method: http.MethodPost, path: "/v1/responses", body: map[string]any{}}, false); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(started); attempts != 2 || elapsed < 150*time.Millisecond {
		t.Errorf("attempts = %d after %v, want 2 with at least the 150ms delay between them", attempts, elapsed)
	}
}
