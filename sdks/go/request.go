package rally

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// request is one call to Rally.
type request struct {
	method string
	// path is the route, its ids already escaped by route.
	path  string
	query url.Values
	// body is encoded as JSON; nil sends no body.
	body any
}

// route joins fixed path parts with caller-supplied ids, each escaped as
// one path segment, so an id with "/" or "?" in it cannot change the route.
func route(parts ...string) string {
	var b strings.Builder
	for i, part := range parts {
		if i%2 == 1 {
			part = url.PathEscape(part)
		}
		b.WriteString(part)
	}
	return b.String()
}

// url is the request's URL: the base URL, which may carry a path prefix,
// then the route, then the query.
func (c *config) url(r request) string {
	u := c.baseURL + r.path
	if len(r.query) > 0 {
		u += "?" + r.query.Encode()
	}
	return u
}

// doJSON sends r and decodes the JSON answer into out.
func (c *config) doJSON(ctx context.Context, r request, out any) error {
	res, err := c.send(ctx, r, false)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(res.body, out); err != nil {
		return &Error{StatusCode: res.status, Message: fmt.Sprintf("Rally answered %d with a body this package could not read", res.status), Err: err}
	}
	return nil
}

// sent is a successful answer: for JSON, body holds all of it; for a
// stream, stream is the unread body and stop ends the call.
type sent struct {
	status int
	body   []byte
	stream io.ReadCloser
	stop   context.CancelFunc
}

// send makes the call, trying again as maxRetries allows. A non-2xx answer
// that is not tried again becomes an *Error.
func (c *config) send(ctx context.Context, r request, stream bool) (*sent, error) {
	var payload []byte
	if r.body != nil {
		var err error
		if payload, err = encodeRequest(r.body); err != nil {
			return nil, &Error{Message: "the request could not be encoded as JSON", Err: err}
		}
	}
	accept := "application/json"
	if stream {
		accept = "text/event-stream"
	}
	for attempt := 0; ; attempt++ {
		last := attempt >= c.maxRetries
		res, retryAfter, err := c.attempt(ctx, r, payload, accept, stream)
		if err == nil {
			return res, nil
		}
		if last || retryAfter < 0 {
			return nil, err
		}
		if retryAfter == 0 {
			retryAfter = c.backoff(attempt, jitter)
		}
		if retryAfter > 0 {
			timer := time.NewTimer(retryAfter)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, &Error{Message: "the call was cancelled while waiting to try again", Err: ctx.Err()}
			case <-timer.C:
			}
		}
	}
}

// attempt makes one try. retryAfter is how long to wait before the next
// try, or negative when the failure is not one to try again.
func (c *config) attempt(ctx context.Context, r request, payload []byte, accept string, stream bool) (res *sent, retryAfter time.Duration, err error) {
	callCtx, cancel := context.WithCancelCause(ctx)
	var timer *time.Timer
	if c.timeout > 0 {
		timer = time.AfterFunc(c.timeout, func() { cancel(context.DeadlineExceeded) })
	}
	done := func() {
		if timer != nil {
			timer.Stop()
		}
	}
	defer func() {
		if err != nil {
			done()
			cancel(nil)
		}
	}()
	failure := func(cause error) (*sent, time.Duration, error) {
		if ctx.Err() != nil {
			return nil, -1, &Error{Message: "the call was cancelled", Err: cause}
		}
		if context.Cause(callCtx) == context.DeadlineExceeded {
			return nil, 0, &Error{Message: fmt.Sprintf("Rally did not answer within %s", c.timeout), Err: context.DeadlineExceeded}
		}
		return nil, 0, &Error{Message: "the connection to Rally failed", Err: cause}
	}

	var body io.Reader
	if payload != nil {
		body = bytes.NewReader(payload)
	}
	req, reqErr := http.NewRequestWithContext(callCtx, r.method, c.url(r), body)
	if reqErr != nil {
		return nil, -1, &Error{Message: "the request could not be built", Err: reqErr}
	}
	req.Header.Set("Accept", accept)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+string(c.apiKey))
	req.Header.Set("User-Agent", "rally-sdk-go/"+Version)
	for name, values := range c.headers {
		req.Header[name] = values
	}

	resp, doErr := c.httpClient.Do(req)
	if doErr != nil {
		return failure(doErr)
	}
	if stream && resp.StatusCode >= 200 && resp.StatusCode < 300 {
		// A proxy that drops Accept gets JSON back; reading that as a stream
		// would yield nothing and no error.
		if !isEventStream(resp.Header.Get("Content-Type")) {
			_ = resp.Body.Close()
			return nil, -1, &Error{StatusCode: resp.StatusCode, Message: fmt.Sprintf("Rally answered %d with %s instead of an event stream", resp.StatusCode, describeContentType(resp.Header.Get("Content-Type")))}
		}
		done()
		return &sent{status: resp.StatusCode, stream: resp.Body, stop: func() { cancel(nil) }}, 0, nil
	}
	data, readErr := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if readErr != nil {
		return failure(readErr)
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		done()
		cancel(nil)
		return &sent{status: resp.StatusCode, body: data}, 0, nil
	}
	rallyErr := errorFromResponse(resp.StatusCode, data)
	if !retryable(resp.StatusCode) {
		return nil, -1, rallyErr
	}
	return nil, retryAfterHeader(resp.Header, time.Now()), rallyErr
}

// isEventStream reports whether a Content-Type header names
// text/event-stream, with or without parameters.
func isEventStream(contentType string) bool {
	mediaType, _, _ := strings.Cut(contentType, ";")
	return strings.EqualFold(strings.TrimSpace(mediaType), "text/event-stream")
}

func describeContentType(contentType string) string {
	if contentType == "" {
		return "no content type"
	}
	return strconv.Quote(contentType)
}

// jitter returns a random number in [0, n). Tests replace it.
var jitter = rand.Int64N

// backoff is the wait before retry number attempt+1 when Rally named none:
// a random duration from zero to the retry delay doubled attempt times,
// capped at its maximum. random(n) returns a number in [0, n).
func (c *config) backoff(attempt int, random func(n int64) int64) time.Duration {
	if c.retryDelay <= 0 {
		return 0
	}
	ceiling := c.retryDelay
	for range attempt {
		if ceiling >= c.retryDelayMax/2 {
			ceiling = c.retryDelayMax
			break
		}
		ceiling *= 2
	}
	ceiling = min(ceiling, c.retryDelayMax)
	return time.Duration(random(int64(ceiling) + 1))
}

func retryable(status int) bool {
	return status == http.StatusRequestTimeout || status == http.StatusTooManyRequests || status >= 500
}

// retryAfterHeader is how long a Retry-After header asks to wait, in seconds
// or as an HTTP date, or zero when there is none to read.
func retryAfterHeader(h http.Header, now time.Time) time.Duration {
	value := strings.TrimSpace(h.Get("Retry-After"))
	if value == "" {
		return 0
	}
	if seconds, err := strconv.ParseFloat(value, 64); err == nil {
		if seconds <= 0 || math.IsNaN(seconds) || math.IsInf(seconds, 0) {
			return 0
		}
		return time.Duration(seconds * float64(time.Second))
	}
	if at, err := http.ParseTime(value); err == nil {
		return max(at.Sub(now), 0)
	}
	return 0
}
