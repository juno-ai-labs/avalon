package rally

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Error is the one error every call returns: a non-2xx answer, a streamed
// error or response.failed event, a stream cut short, or a failure that never
// reached Rally (a refused connection, a timeout, a cancelled context).
//
// Its fields come from Rally's error body, {"error": {type, code, param,
// message}}, so a caller can branch on Code and read which field Param
// names:
//
//	var rerr *rally.Error
//	if errors.As(err, &rerr) && rerr.Code == "invalid_field" {
//		log.Printf("Rally rejected %s", rerr.Param)
//	}
//
// The message is Rally's own or one this package wrote. It never holds the
// API key, an MCP token or anything from the request body, so it is safe to
// log.
type Error struct {
	// StatusCode is the HTTP status, or 0 when there was no HTTP answer to
	// read one from: a transport failure or an error inside a stream.
	StatusCode int
	// Type is Rally's error class, such as "authentication_error" or
	// "invalid_request_error".
	Type string
	// Code is the machine-readable reason, such as "invalid_api_key" or
	// "invalid_field".
	Code string
	// Param is the path of the field Rally rejected, such as "model" or
	// "participants[1].id"; empty when the error is not about one field.
	Param string
	// Message is the human-readable reason.
	Message string
	// Err is the underlying failure, such as a *url.Error or
	// context.DeadlineExceeded, when the error did not come from Rally.
	Err error
}

func (e *Error) Error() string {
	var b strings.Builder
	b.WriteString("rally: ")
	if e.StatusCode != 0 {
		fmt.Fprintf(&b, "%d ", e.StatusCode)
	}
	if e.Code != "" {
		b.WriteString(e.Code)
		b.WriteString(": ")
	}
	b.WriteString(e.Message)
	if e.Param != "" {
		fmt.Fprintf(&b, " (param %q)", e.Param)
	}
	if e.Err != nil {
		b.WriteString(": ")
		b.WriteString(e.Err.Error())
	}
	return b.String()
}

// Unwrap returns the underlying failure, so errors.Is(err,
// context.DeadlineExceeded) works on a timed-out call.
func (e *Error) Unwrap() error { return e.Err }

// errorBody is Rally's error envelope. Every field is optional on the wire.
type errorBody struct {
	Error *struct {
		Type    *string `json:"type"`
		Code    *string `json:"code"`
		Param   *string `json:"param"`
		Message *string `json:"message"`
	} `json:"error"`
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// errorFromResponse decodes a non-2xx answer. A body that is not Rally's
// envelope (a proxy's HTML page, an empty body) still yields an error with
// the status.
func errorFromResponse(status int, body []byte) *Error {
	var parsed errorBody
	if json.Unmarshal(body, &parsed) != nil || parsed.Error == nil {
		return &Error{StatusCode: status, Message: fmt.Sprintf("Rally answered %d without an error body.", status)}
	}
	e := parsed.Error
	message := deref(e.Message)
	if message == "" {
		message = fmt.Sprintf("Rally answered %d.", status)
	}
	return &Error{StatusCode: status, Type: deref(e.Type), Code: deref(e.Code), Param: deref(e.Param), Message: message}
}
