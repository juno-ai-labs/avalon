package rally

import (
	"bufio"
	"bytes"
	"io"
	"strings"
)

// sseEvent is one server-sent event as the server wrote it.
type sseEvent struct {
	// event is the "event:" field, or "" when the block had none.
	event string
	// data is the "data:" lines joined with "\n".
	data string
}

// sseReader reads a text/event-stream body into events, per the HTML
// standard's parsing rules: lines end in CRLF, LF or CR; a line starting
// with ":" is a comment; a field without a colon has an empty value; one
// space after the colon is dropped; a blank line dispatches the event; a
// block with no data is not an event. Two departures: a block whose data is
// blank is not an event either, since every Rally event is a JSON object and
// a proxy may send "data:" alone as a keep-alive; and a body that ends inside
// an event (a partial line, or fields with no closing blank line) is an
// error rather than a dropped event, since Rally ends every event with a
// blank line, so such a body was cut short.
type sseReader struct {
	r       *bufio.Reader
	started bool
	// lastCR is set when the previous line ended in CR, so an LF right
	// after it ends nothing.
	lastCR bool
}

func newSSEReader(r io.Reader) *sseReader { return &sseReader{r: bufio.NewReader(r)} }

// next returns the next event, or io.EOF when the stream ended cleanly
// between events, or an [*Error] when it ended inside one. Any other
// error is the body's own.
func (s *sseReader) next() (sseEvent, error) {
	var (
		event    string
		hasEvent bool
		data     strings.Builder
		hasData  bool
	)
	for {
		line, partial, err := s.line()
		if err != nil {
			if err == io.EOF && (partial || hasEvent || hasData) {
				return sseEvent{}, &Error{Message: "the stream ended in the middle of an event", Err: io.ErrUnexpectedEOF}
			}
			return sseEvent{}, err
		}
		if line == "" {
			if hasData && strings.TrimSpace(data.String()) != "" {
				return sseEvent{event: event, data: data.String()}, nil
			}
			event, hasEvent, hasData = "", false, false
			data.Reset()
			continue
		}
		if line[0] == ':' {
			continue
		}
		field, value, found := strings.Cut(line, ":")
		if found {
			value = strings.TrimPrefix(value, " ")
		}
		switch field {
		case "event":
			event, hasEvent = value, true
		case "data":
			if hasData {
				data.WriteByte('\n')
			}
			data.WriteString(value)
			hasData = true
		}
	}
}

// line reads one line without its ending. On an error, partial reports
// whether the body stopped partway through a line.
func (s *sseReader) line() (line string, partial bool, err error) {
	var b bytes.Buffer
	for {
		c, err := s.r.ReadByte()
		if err != nil {
			return "", b.Len() > 0, err
		}
		if !s.started {
			s.started = true
			// A UTF-8 byte order mark at the very start is not content.
			if c == 0xEF {
				if bom, _ := s.r.Peek(2); bytes.Equal(bom, []byte{0xBB, 0xBF}) {
					_, _ = s.r.Discard(2)
					continue
				}
			}
		}
		if s.lastCR {
			s.lastCR = false
			if c == '\n' {
				continue
			}
		}
		switch c {
		case '\n':
			return b.String(), false, nil
		case '\r':
			s.lastCR = true
			return b.String(), false, nil
		}
		b.WriteByte(c)
	}
}
