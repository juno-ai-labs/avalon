package rally

import (
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// Client is a Rally client. Create one with [NewClient] and share it: it is
// safe for concurrent use.
type Client struct {
	// Responses is the stateless shape: POST /v1/responses and its compact
	// endpoint.
	Responses *ResponseService
	// Sessions is the stateful shape: /v1/sessions, its participants and
	// its events.
	Sessions *SessionService
}

// config is what every call needs. A call's options apply to a copy. The
// services hold it behind a pointer, so printing a Client or a service shows
// an address, never the API key.
type config struct {
	apiKey     Secret
	baseURL    string
	httpClient *http.Client
	maxRetries int
	// retryDelay and retryDelayMax bound the wait before a retry that
	// Rally gave no Retry-After for; zero tries again at once.
	retryDelay    time.Duration
	retryDelayMax time.Duration
	timeout       time.Duration
	headers       http.Header
}

// Option configures a [Client], or one call when passed to a method, where
// it overrides the client's setting for that call only.
type Option func(*config)

// WithAPIKey sets the API key, sent as "Authorization: Bearer <key>". The
// default is the RALLY_API_KEY environment variable.
func WithAPIKey(key string) Option {
	return func(c *config) { c.apiKey = Secret(key) }
}

// WithBaseURL sets where the Rally server is, such as
// "https://rally.example.com", without /v1. The default is the
// RALLY_BASE_URL environment variable. There is no built-in default,
// because Rally is self-hosted first.
func WithBaseURL(baseURL string) Option {
	return func(c *config) { c.baseURL = baseURL }
}

// WithHTTPClient sets the HTTP client every call uses. The default is
// [http.DefaultClient]. TLS settings are the client's own; this package sets
// none.
func WithHTTPClient(client *http.Client) Option {
	return func(c *config) { c.httpClient = client }
}

// WithMaxRetries sets how many times a call is tried again after a
// connection failure, a timeout, or a 408, 429 or 5xx answer. It waits as
// long as a Retry-After header asks, else as [WithRetryDelay] sets. There is
// no default: a call makes one attempt. Streams are retried only until
// their headers arrive. Session events posted with retries on carry a client
// event id, which Rally stores once, so a retried post is not stored twice.
func WithMaxRetries(n int) Option {
	return func(c *config) { c.maxRetries = max(n, 0) }
}

// WithRetryDelay sets the wait before a retry Rally gave no Retry-After for:
// a random duration up to initial, doubling with each retry, never more than
// maxDelay, so clients retrying an overloaded server spread out instead of
// arriving together. There is no default: without it, a retry is sent at
// once. maxDelay below initial is raised to it.
func WithRetryDelay(initial, maxDelay time.Duration) Option {
	return func(c *config) {
		c.retryDelay = max(initial, 0)
		c.retryDelayMax = max(maxDelay, c.retryDelay)
	}
}

// WithTimeout sets how long each attempt may take: for a JSON answer, until
// its whole body is read; for a stream, until its headers arrive. There is
// no default: a call waits as long as its context allows.
func WithTimeout(d time.Duration) Option {
	return func(c *config) { c.timeout = max(d, 0) }
}

// WithHeader sets a header sent with every call, or with one call when
// passed to a method.
func WithHeader(name, value string) Option {
	return func(c *config) { c.headers.Set(name, value) }
}

// NewClient returns a client. The API key and base URL come from the
// options, else from the RALLY_API_KEY and RALLY_BASE_URL environment
// variables; a client without either fails here, with a message naming both
// ways to set it.
func NewClient(opts ...Option) (*Client, error) {
	cfg := &config{
		apiKey:     Secret(strings.TrimSpace(os.Getenv("RALLY_API_KEY"))),
		baseURL:    strings.TrimSpace(os.Getenv("RALLY_BASE_URL")),
		httpClient: http.DefaultClient,
		headers:    http.Header{},
	}
	for _, opt := range opts {
		opt(cfg)
	}
	if cfg.apiKey == "" {
		return nil, &Error{Message: "no API key: pass rally.WithAPIKey to rally.NewClient, or set the RALLY_API_KEY environment variable"}
	}
	if cfg.baseURL == "" {
		return nil, &Error{Message: "no base URL: pass rally.WithBaseURL to rally.NewClient, or set the RALLY_BASE_URL environment variable"}
	}
	// The URL is not repeated in the message: it could carry credentials.
	if parsed, err := url.Parse(cfg.baseURL); err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, &Error{Message: "the base URL is not an http or https URL with a host"}
	}
	cfg.baseURL = strings.TrimRight(cfg.baseURL, "/")
	if cfg.httpClient == nil {
		cfg.httpClient = http.DefaultClient
	}
	return &Client{
		Responses: &ResponseService{config: cfg},
		Sessions: &SessionService{
			config:       cfg,
			Participants: &ParticipantService{config: cfg},
			Events:       &EventService{config: cfg},
		},
	}, nil
}

// with returns the configuration for one call: the client's, with the
// call's options applied to a copy.
func (c *config) with(opts []Option) *config {
	if len(opts) == 0 {
		return c
	}
	call := *c
	call.headers = c.headers.Clone()
	for _, opt := range opts {
		opt(&call)
	}
	if call.httpClient == nil {
		call.httpClient = http.DefaultClient
	}
	return &call
}
