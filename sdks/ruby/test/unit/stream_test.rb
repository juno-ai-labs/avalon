# frozen_string_literal: true

require "test_helper"
require "json"

class StreamTest < Minitest::Test
  # The body of a streamed answer, in the chunks given. Like a connection,
  # it cannot be read once it is closed.
  class Chunks
    attr_reader :closed

    def initialize(*chunks)
      @chunks = chunks
      @closed = false
    end

    def each
      @chunks.each do |chunk|
        raise IOError, "attempt to read body out of block" if @closed

        yield chunk
      end
    end

    def close
      @closed = true
    end
  end

  def frame(type, data)
    "event: #{type}\ndata: #{JSON.generate({ type: type, **data })}\n\n"
  end

  def response_stream(*chunks)
    Rally::Stream.new(Chunks.new(*chunks), event_class: Rally::ResponseEvent, terminal: Rally::Resources::Responses::TERMINAL)
  end

  def test_yields_typed_events_until_the_final_one
    body = frame("response.output_text.delta", delta: "Echo: ") + frame("response.output_text.delta", delta: "hi") +
           frame("response.completed", response: { output: [] })

    events = response_stream(body[0, 30], body[30..]).to_a

    assert_equal [Rally::ResponseEvents::OutputTextDelta, Rally::ResponseEvents::OutputTextDelta, Rally::ResponseEvents::Completed],
                 events.map(&:class)
    assert_equal "Echo: hi", events.first(2).map(&:delta).join
  end

  def test_a_response_failed_event_raises_with_its_code
    body = frame("response.failed", response: { status: "failed", error: { code: "upstream_error", message: "The upstream failed." } })

    error = assert_raises(Rally::StreamError) { response_stream(body).each { nil } }

    assert_equal ["upstream_error", "The upstream failed.", nil], [error.code, error.message, error.status]
  end

  def test_a_rally_error_event_raises_with_its_code
    body = frame("error", error: { code: "internal_error", message: "Rally failed while running this request." })
    stream = Rally::Stream.new(Chunks.new(body), event_class: Rally::SessionEvent)

    error = assert_raises(Rally::StreamError) { stream.to_a }

    assert_equal "internal_error", error.code
  end

  def test_a_response_stream_that_ends_before_its_final_event_raises
    error = assert_raises(Rally::StreamError) { response_stream(frame("response.created", response: {})).to_a }

    assert_equal "The stream ended before Rally sent its final event.", error.message
  end

  def test_a_session_stream_has_no_final_event_to_wait_for
    stream = Rally::Stream.new(Chunks.new(frame("session.idle", sequence: 3)), event_class: Rally::SessionEvent)

    assert_equal([[Rally::SessionEvents::Idle, 3]], stream.map { |event| [event.class, event.sequence] })
  end

  def test_leaving_the_loop_early_closes_the_connection
    chunks = Chunks.new(frame("response.created", response: {}), frame("response.completed", response: {}))

    first = Rally::Stream.new(chunks, event_class: Rally::ResponseEvent, terminal: %w[response.completed]).first

    assert_equal "response.created", first.type
    assert chunks.closed
  end

  def test_a_stream_is_read_once
    stream = Rally::Stream.new(Chunks.new(frame("session.idle", {})), event_class: Rally::SessionEvent)
    stream.to_a

    assert_raises(Rally::StreamError) { stream.to_a }
  end

  def test_an_event_that_is_not_json_raises_without_quoting_it
    error = assert_raises(Rally::StreamError) { response_stream("data: {secret\n\n").to_a }

    assert_equal "Rally sent a stream event that is not JSON.", error.message
  end

  def test_each_without_a_block_is_a_lazy_enumerator
    body = frame("response.output_text.delta", delta: "a") + frame("response.completed", response: {})

    deltas = response_stream(body).each.lazy.select { |event| event.type == "response.output_text.delta" }.map(&:delta)

    assert_equal ["a"], deltas.to_a
  end

  def test_each_without_a_block_reads_one_event_per_next
    body = frame("response.created", response: {}) + frame("response.completed", response: {})
    events = response_stream(body).each

    assert_equal %w[response.created response.completed], [events.next.type, events.next.type]
  end
end
