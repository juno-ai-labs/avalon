package rally

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"iter"
)

// Stream is the events of one streamed call. Range over [Stream.All], which
// closes the stream when the loop ends:
//
//	stream, err := client.Responses.NewStreaming(ctx, params)
//	if err != nil {
//		return err
//	}
//	for event, err := range stream.All() {
//		if err != nil {
//			return err
//		}
//		...
//	}
//
// Or read it like a bufio.Scanner, and close it when done, which also ends
// the call early:
//
//	stream, err := client.Responses.NewStreaming(ctx, params)
//	if err != nil {
//		return err
//	}
//	defer stream.Close()
//	for stream.Next() {
//		event := stream.Current()
//		...
//	}
//	if err := stream.Err(); err != nil {
//		return err
//	}
//
// A streamed "error" or "response.failed" event ends the stream with an
// [*Error] from Err, and so does a stream that ends before its final event
// or partway through an event; that error wraps [io.ErrUnexpectedEOF].
// A Stream is not safe for concurrent use.
type Stream[T any] struct {
	ctx     context.Context
	body    io.ReadCloser
	stop    context.CancelFunc
	reader  *sseReader
	decode  func(data []byte, eventType string) (T, error)
	final   map[string]bool
	current T
	err     error
	ended   bool
	sawEnd  bool
}

func newStream[T any](ctx context.Context, s *sent, final map[string]bool, decode func(data []byte, eventType string) (T, error)) *Stream[T] {
	return &Stream[T]{ctx: ctx, body: s.stream, stop: s.stop, reader: newSSEReader(s.stream), decode: decode, final: final}
}

// Next reads the next event, reporting whether there is one. It returns
// false at the end of the stream or on an error; Err tells which.
func (s *Stream[T]) Next() bool {
	if s.ended {
		return false
	}
	frame, err := s.reader.next()
	if err != nil {
		s.finish(err)
		return false
	}
	var head struct {
		Type  string          `json:"type"`
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal([]byte(frame.data), &head); err != nil {
		s.finish(&Error{Message: "Rally sent a stream event that is not a JSON object", Err: err})
		return false
	}
	if head.Type == "" {
		head.Type = frame.event
	}
	switch head.Type {
	case "error":
		// The error object, or the event itself when it carries the fields.
		raw := head.Error
		if len(raw) == 0 {
			raw = json.RawMessage(frame.data)
		}
		s.finish(streamedError(raw, "Rally reported an error in the stream"))
		return false
	case "response.failed":
		var failed struct {
			Response struct {
				Error json.RawMessage `json:"error"`
			} `json:"response"`
		}
		_ = json.Unmarshal([]byte(frame.data), &failed)
		s.finish(streamedError(failed.Response.Error, "Rally could not finish the response"))
		return false
	}
	event, err := s.decode([]byte(frame.data), head.Type)
	if err != nil {
		s.finish(&Error{Message: "Rally sent a stream event this package could not read", Err: err})
		return false
	}
	s.current = event
	if s.final[head.Type] {
		s.sawEnd = true
	}
	return true
}

// All returns the stream's remaining events as an iterator, for range. The
// error that ended the stream, if any, is the last pair, with a zero event.
// The stream is closed when the loop ends, however it ends, so a loop left
// early ends the call.
func (s *Stream[T]) All() iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		defer func() { _ = s.Close() }()
		for s.Next() {
			if !yield(s.current, nil) {
				return
			}
		}
		if s.err != nil {
			var zero T
			yield(zero, s.err)
		}
	}
}

// Current returns the event the last successful Next read.
func (s *Stream[T]) Current() T { return s.current }

// Err returns the error that ended the stream, or nil when it ended
// cleanly.
func (s *Stream[T]) Err() error { return s.err }

// Close ends the call and releases its connection. It is safe to call more
// than once.
func (s *Stream[T]) Close() error {
	s.ended = true
	s.stop()
	return s.body.Close()
}

func (s *Stream[T]) finish(err error) {
	s.ended = true
	switch {
	case errors.Is(err, io.EOF):
		if s.final != nil && !s.sawEnd {
			s.err = &Error{Message: "the stream ended before Rally sent its final event", Err: io.ErrUnexpectedEOF}
		}
	case s.ctx.Err() != nil:
		s.err = &Error{Message: "the stream was cancelled", Err: s.ctx.Err()}
	default:
		var rallyErr *Error
		if errors.As(err, &rallyErr) {
			s.err = rallyErr
		} else {
			s.err = &Error{Message: "the stream broke", Err: err}
		}
	}
	s.stop()
	_ = s.body.Close()
}

// streamedError reads {code, message} and any of type and param from an
// error object inside a stream event.
func streamedError(raw json.RawMessage, fallback string) *Error {
	var body struct {
		Type    string `json:"type"`
		Code    string `json:"code"`
		Param   string `json:"param"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &body)
	if body.Message == "" {
		body.Message = fallback
	}
	if body.Type == "error" {
		// The event's own type, not an error class.
		body.Type = ""
	}
	return &Error{Type: body.Type, Code: body.Code, Param: body.Param, Message: body.Message}
}
