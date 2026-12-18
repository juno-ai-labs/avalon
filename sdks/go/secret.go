package rally

import (
	"encoding/json"
	"fmt"
	"log/slog"
)

// Secret is a credential, such as an MCP server's token. Only a request to
// Rally carries its value. Everywhere else it is "[redacted]": with every fmt
// verb, as a log/slog value, and in JSON, so json.Marshal of a struct that
// holds one, or a slog.JSONHandler logging that struct, does not show it.
// Use string(s) to read the value.
type Secret string

const redacted = "[redacted]"

// String returns "[redacted]". Use string(s) to read the value.
func (Secret) String() string { return redacted }

// GoString returns "[redacted]", for %#v.
func (Secret) GoString() string { return redacted }

// Format writes "[redacted]" for every verb, %q and %x included.
func (Secret) Format(f fmt.State, _ rune) { _, _ = f.Write([]byte(redacted)) }

// LogValue keeps the value out of log/slog output.
func (Secret) LogValue() slog.Value { return slog.StringValue(redacted) }

// MarshalJSON writes "[redacted]". A request to Rally is encoded on its own
// path, which writes the value.
func (s Secret) MarshalJSON() ([]byte, error) { return s.marshalJSON(false) }

func (s Secret) marshalJSON(reveal bool) ([]byte, error) {
	if reveal {
		return json.Marshal(string(s))
	}
	return json.Marshal(redacted)
}
