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

  def test_open_with_a_block_yields_each_event_then_closes_the_connection
    chunks = Chunks.new(frame("session.in_progress", {}), frame("session.idle", {}))
    types = []

    Rally::Stream.open(chunks, event_class: Rally::SessionEvent) { |event| types << event.type }

    assert_equal %w[session.in_progress session.idle], types
    assert chunks.closed
  end

  def test_open_with_a_block_that_raises_still_closes_the_connection
    chunks = Chunks.new(frame("session.in_progress", {}), frame("session.idle", {}))

    error = assert_raises(RuntimeError) do
      Rally::Stream.open(chunks, event_class: Rally::SessionEvent) { |event| raise "stopped at #{event.type}" }
    end

    assert_equal "stopped at session.in_progress", error.message
    assert chunks.closed
  end

  def test_open_without_a_block_returns_the_stream_unread
    chunks = Chunks.new(frame("session.idle", {}))

    stream = Rally::Stream.open(chunks, event_class: Rally::SessionEvent)

    refute chunks.closed
    assert_equal ["session.idle"], stream.map(&:type)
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

  ADDRESSING = { "decision" => "agent", "source" => "model", "model" => "test/addressing" }.freeze
  CALL = { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_weather" }.freeze
  ARGUMENTS = '{"city":"Paris"}'

  # A stateless stream in the order Rally sends a function call.
  def function_call_events
    started = { id: "r", status: "in_progress", output: [], addressing: ADDRESSING }
    finished = { id: "r", status: "completed", output: [{ **CALL, arguments: ARGUMENTS }], addressing: ADDRESSING }
    response_stream(
      frame("response.created", sequence_number: 0, response: started),
      frame("response.output_item.added", sequence_number: 1, output_index: 0, item: { **CALL, arguments: "", status: "in_progress" }),
      frame("response.function_call_arguments.delta", sequence_number: 2, item_id: "fc_1", output_index: 0, delta: '{"city":'),
      frame("response.function_call_arguments.delta", sequence_number: 3, item_id: "fc_1", output_index: 0, delta: '"Paris"}'),
      frame("response.function_call_arguments.done", sequence_number: 4, item_id: "fc_1", output_index: 0, arguments: ARGUMENTS),
      frame("response.output_item.done", sequence_number: 5, output_index: 0, item: { **CALL, arguments: ARGUMENTS, status: "completed" }),
      frame("response.completed", sequence_number: 6, response: finished)
    ).to_a
  end

  def test_a_streamed_function_call_decodes_in_order_with_the_added_item_empty_and_the_arguments_in_the_deltas
    events = function_call_events

    assert_equal %w[response.created response.output_item.added response.function_call_arguments.delta
                    response.function_call_arguments.delta response.function_call_arguments.done
                    response.output_item.done response.completed], events.map(&:type)
    added = events[1].item

    assert_equal [Rally::Items::FunctionCall, "call_1", ""], [added.class, added.call_id, added.arguments]
    assert_equal ['{"city":', '"Paris"}'], events.grep(Rally::ResponseEvents::FunctionCallArgumentsDelta).map(&:delta)
    assert_equal [ARGUMENTS], events.last.response.output.grep(Rally::Items::FunctionCall).map(&:arguments)
  end

  def test_a_stream_reads_addressing_from_the_created_and_the_final_response
    events = function_call_events

    assert_equal [Rally::ResponseEvents::Created, Rally::ResponseEvents::Completed], [events.first.class, events.last.class]
    addressing = [events.first, events.last].map { |event| event.response.addressing.to_h }

    assert_equal [ADDRESSING, ADDRESSING], addressing
  end

  def test_each_without_a_block_reads_one_event_per_next
    body = frame("response.created", response: {}) + frame("response.completed", response: {})
    events = response_stream(body).each

    assert_equal %w[response.created response.completed], [events.next.type, events.next.type]
  end
end
