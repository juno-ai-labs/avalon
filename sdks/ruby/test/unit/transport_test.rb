# frozen_string_literal: true

require "test_helper"
require "json"
require "socket"
require "support/fake_http"

# Retries, timeouts and transport failures: what the real server cannot be
# made to do on demand, against a scripted HTTP server.
class TransportTest < Minitest::Test
  UNAVAILABLE = [503, { "content-type" => "application/json" },
                 '{"error":{"type":"api_error","code":"unavailable","param":null,"message":"Try again."}}'].freeze
  LIST = [200, { "content-type" => "application/json" }, '{"object":"list","data":[]}'].freeze
  KEY = "rk_live_do_not_print_me"

  def teardown
    @server&.stop
  end

  def client(answers, **)
    @server = FakeHTTP.new(answers)
    Rally::Client.new(api_key: KEY, base_url: @server.url, **)
  end

  def post_message(rally)
    rally.sessions.events.create("sess_1", events: [{ type: "session.input.message", content: "hi" }])
  end

  def test_without_retries_a_failed_call_is_made_once
    rally = client([UNAVAILABLE, LIST])

    error = assert_raises(Rally::InternalServerError) { post_message(rally) }

    assert_equal [503, "unavailable"], [error.status, error.code]
    assert_equal 1, @server.requests.size
  end

  def test_with_retries_a_5xx_is_tried_again_until_it_succeeds
    rally = client([UNAVAILABLE, UNAVAILABLE, LIST], max_retries: 2)

    assert_equal "list", post_message(rally).object
    assert_equal 3, @server.requests.size
  end

  def test_creating_a_session_is_never_retried
    rally = client([UNAVAILABLE, LIST], max_retries: 2)

    assert_raises(Rally::InternalServerError) { rally.sessions.create(agent: { model: "m" }) }
    assert_equal 1, @server.requests.size
  end

  def test_a_retried_event_post_carries_the_same_client_event_ids
    rally = client([UNAVAILABLE, LIST], max_retries: 1)

    post_message(rally)

    bodies = @server.requests.map { |request| JSON.parse(request.body) }

    assert_equal bodies.first, bodies.last
    assert_match(/\Aevt_[0-9a-f]{24}\z/, bodies.first.dig("events", 0, "id"))
  end

  def test_without_retries_events_are_sent_as_written
    rally = client([LIST])

    post_message(rally)

    assert_equal({ "events" => [{ "type" => "session.input.message", "content" => "hi" }] }, JSON.parse(@server.requests.first.body))
  end

  def test_a_4xx_other_than_408_and_429_is_not_retried
    rally = client([[400, {}, '{"error":{"code":"invalid_field","param":"events","message":"m"}}'], LIST], max_retries: 3)

    assert_raises(Rally::BadRequestError) { post_message(rally) }
    assert_equal 1, @server.requests.size
  end

  def test_sends_the_key_as_a_bearer_token
    rally = client([LIST])

    post_message(rally)

    assert_equal "Bearer #{KEY}", @server.requests.first.headers["authorization"]
  end

  def test_a_refused_connection_has_no_status_and_keeps_the_runtimes_error
    port = TCPServer.open("127.0.0.1", 0) { |server| server.addr[1] }
    rally = Rally::Client.new(api_key: KEY, base_url: "http://127.0.0.1:#{port}")

    error = assert_raises(Rally::APIConnectionError) { rally.sessions.retrieve("sess_1") }

    assert_nil error.status
    assert_instance_of Errno::ECONNREFUSED, error.cause
    refute_includes error.message, KEY
  end

  # Bounded in time: net/http's own 60-second read timeout raises the same
  # Net::ReadTimeout, so only the time taken shows that +timeout:+ applied.
  def test_a_timeout_raises_the_timeout_error_once_the_set_timeout_passes
    rally = client([:hang], timeout: 0.2)
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)

    error = assert_raises(Rally::APITimeoutError) { rally.sessions.retrieve("sess_1") }

    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 5
    assert_nil error.status
    assert_instance_of Net::ReadTimeout, error.cause
  end

  # The contract has no default timeout, so net/http's built-in 60 seconds
  # for opening, reading and writing must not reach a connection.
  def test_without_a_timeout_a_connection_has_no_open_read_or_write_timeout
    client([])
    defaults = Rally::RequestSettings.build(timeout: nil, max_retries: nil, retry_delay: nil, headers: {})
    transport = Rally::Transport.new(base_url: @server.url, api_key: KEY, defaults: defaults)
    http = transport.send(:connection, transport.base_uri, nil)

    assert_equal [nil, nil, nil], [http.open_timeout, http.read_timeout, http.write_timeout]
  ensure
    transport&.finish(http) if http
  end

  def test_an_answer_that_is_not_http_is_a_connection_error_and_is_retried
    rally = client(["garbage not http\r\n\r\n", "garbage not http\r\n\r\n"], max_retries: 1)

    error = assert_raises(Rally::APIConnectionError) { rally.sessions.retrieve("sess_1") }

    assert_equal [nil, Net::HTTPBadResponse, 2], [error.status, error.cause.class, @server.requests.size]
  end

  def test_a_stream_whose_answer_is_not_http_is_a_connection_error
    rally = client(["garbage not http\r\n\r\n"])

    error = assert_raises(Rally::APIConnectionError) { rally.responses.stream(model: "m", input: "hi") }

    assert_instance_of Net::HTTPBadResponse, error.cause
  end

  def test_a_streamed_call_given_a_block_yields_its_events_and_returns_once_the_stream_ends
    done = "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"output\":[]}}\n\n"
    rally = client([[200, { "content-type" => "text/event-stream" }, done]] * 2)
    types = []

    rally.responses.stream(model: "m", input: "hi") { |event| types << event.type }
    rally.responses.create(model: "m", input: "hi", stream: true) { |event| types << event.type }

    assert_equal %w[response.completed response.completed], types
    assert_equal([true, true], @server.requests.map { |request| JSON.parse(request.body)["stream"] })
  end

  def test_a_block_given_to_a_call_that_is_not_streamed_raises_before_anything_is_sent
    rally = client([[200, { "content-type" => "application/json" }, '{"id":"resp_1","output":[]}']])

    error = assert_raises(ArgumentError) { rally.responses.create(model: "m", input: "hi") { |event| event } }

    assert_equal "A block reads a stream. Pass stream: true, or call responses.stream.", error.message
    assert_empty @server.requests
  end

  def test_a_stream_read_on_another_thread_raises_a_rally_error
    idle = "event: session.idle\ndata: {\"type\":\"session.idle\"}\n\n"
    rally = client([[200, { "content-type" => "text/event-stream" }, idle]])
    stream = rally.sessions.events.stream("sess_1", events: [{ type: "session.input.message", content: "hi" }])

    raised = Thread.new do
      stream.to_a
      nil
    rescue StandardError => e
      e
    end.value

    assert_equal [Rally::Error, "A Rally stream is read on the thread that made the call; " \
                                "read it there, or make the call on the thread that reads it."], [raised.class, raised.message]
  end

  def test_an_io_error_raised_by_the_callers_block_reaches_the_caller_unchanged
    rally = client([chunked_sse(ITEM_DONE, IDLE)])
    stream = rally.sessions.events.stream("sess_1", events: [{ type: "session.input.message", content: "hi" }])

    error = assert_raises(IOError) do
      stream.each { |event| raise IOError, "client disconnected" if event.type == "session.item.done" }
    end

    assert_equal [IOError, "client disconnected"], [error.class, error.message]
  end

  def test_a_stop_iteration_raised_by_the_callers_block_propagates_and_the_next_call_succeeds
    rally = client([chunked_sse(ITEM_DONE, IDLE), [200, { "content-type" => "application/json" }, '{"id":"sess_1","object":"session"}']])
    stream = rally.sessions.events.stream("sess_1", events: [{ type: "session.input.message", content: "hi" }])
    seen = []

    assert_raises(StopIteration) do
      stream.each do |event|
        seen << event.type
        raise StopIteration if event.type == "session.item.done"
      end
    end

    assert_equal ["session.item.done"], seen
    assert_equal "sess_1", rally.sessions.retrieve("sess_1").id
  end

  # Answers +rand+ with the top of its range, so a backoff waits its whole
  # ceiling.
  class Highest
    def self.rand
      0.999
    end
  end

  def elapsed
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    yield
    Process.clock_gettime(Process::CLOCK_MONOTONIC) - started
  end

  def transport(answers, retry_delay:)
    @server = FakeHTTP.new(answers)
    defaults = Rally::RequestSettings.build(timeout: nil, max_retries: 1, retry_delay: retry_delay, headers: {})
    Rally::Transport.new(base_url: @server.url, api_key: KEY, defaults: defaults, random: Highest)
  end

  def test_a_retry_rally_gave_no_retry_after_for_waits_the_backoff
    rally = transport([UNAVAILABLE, LIST], retry_delay: { initial: 0.4, max: 0.4 })

    took = elapsed { rally.request("GET", "/v1/sessions/s/events") }

    assert_operator took, :>=, 0.39
    assert_equal 2, @server.requests.size
  end

  def test_a_retry_after_header_wins_over_the_backoff
    waited = [503, { "content-type" => "application/json", "retry-after" => "0" }, UNAVAILABLE[2]]
    rally = transport([waited, LIST], retry_delay: { initial: 30, max: 30 })

    took = elapsed { rally.request("GET", "/v1/sessions/s/events") }

    assert_operator took, :<, 5
  end

  def test_a_failed_connection_is_retried_after_the_backoff
    rally = transport(["garbage not http\r\n\r\n", LIST], retry_delay: { initial: 0.4, max: 0.4 })

    took = elapsed { rally.request("GET", "/v1/sessions/s/events") }

    assert_operator took, :>=, 0.39
  end

  def test_a_calls_max_retries_overrides_the_clients
    rally = client([UNAVAILABLE, LIST])

    page = rally.sessions.events.list("sess_1", request_options: { max_retries: 1 })

    assert_equal ["list", 2], [page.object, @server.requests.size]
  end

  def test_a_calls_zero_retries_turns_the_clients_off
    rally = client([UNAVAILABLE, LIST], max_retries: 2)

    assert_raises(Rally::InternalServerError) { rally.sessions.retrieve("sess_1", request_options: { max_retries: 0 }) }
    assert_equal 1, @server.requests.size
  end

  def test_an_event_post_retried_by_its_own_option_carries_client_event_ids
    rally = client([UNAVAILABLE, LIST])

    rally.sessions.events.create("sess_1", events: [{ type: "session.input.message", content: "hi" }],
                                           request_options: { max_retries: 1 })

    bodies = @server.requests.map { |request| JSON.parse(request.body) }

    assert_equal bodies.first, bodies.last
    assert_match(/\Aevt_[0-9a-f]{24}\z/, bodies.first.dig("events", 0, "id"))
  end

  def test_a_calls_headers_join_the_clients_and_are_not_sent_in_the_body
    rally = client([[200, { "content-type" => "application/json" }, '{"id":"resp_1","output":[]}']],
                   default_headers: { "x-team" => "growth" })

    rally.responses.create(model: "m", input: "hi", request_options: { headers: { "x-trace" => "t-1" } })

    request = @server.requests.first

    assert_equal %w[growth t-1], request.headers.values_at("x-team", "x-trace")
    assert_equal({ "model" => "m", "input" => "hi" }, JSON.parse(request.body))
  end

  def test_a_calls_timeout_applies_when_the_client_has_none
    rally = client([:hang])

    took = elapsed do
      assert_raises(Rally::APITimeoutError) { rally.sessions.retrieve("sess_1", request_options: { timeout: 0.2 }) }
    end

    assert_operator took, :<, 5
  end

  def test_an_unknown_request_option_is_refused_by_name
    rally = client([])

    error = assert_raises(ArgumentError) { rally.sessions.retrieve("sess_1", request_options: { retries: 1 }) }

    assert_equal "Unknown request option :retries; the options are timeout, max_retries, retry_delay, headers.", error.message
  end

  # The timeout bounds the wait for a stream's headers. A turn may then go
  # quiet for longer, while a tool runs, and the stream must keep going.
  def test_a_stream_may_go_quiet_for_longer_than_the_timeout_once_its_headers_arrive
    quiet = lambda do |socket|
      socket.write("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n")
      socket.write("#{ITEM_DONE.bytesize.to_s(16)}\r\n#{ITEM_DONE}\r\n")
      sleep 0.6
      socket.write("#{IDLE.bytesize.to_s(16)}\r\n#{IDLE}\r\n0\r\n\r\n")
    end
    rally = client([quiet], timeout: 0.2)

    events = rally.sessions.events.stream("sess_1", events: [{ type: "session.input.message", content: "hi" }]).map(&:type)

    assert_equal %w[session.item.done session.idle], events
  end

  # A session stream has no final event, so only the cut frame shows that
  # the body was cut short.
  def test_a_session_stream_cut_off_inside_an_event_raises
    rally = client([chunked_sse(ITEM_DONE, "event: session.idle\ndata: {\"type\":\"session")])
    seen = []

    error = assert_raises(Rally::StreamError) do
      rally.sessions.events.stream("sess_1", events: [{ type: "session.input.message", content: "hi" }]).each { |event| seen << event.type }
    end

    assert_equal [["session.item.done"], "The stream ended in the middle of an event."], [seen, error.message]
  end

  ITEM_DONE = "event: session.item.done\ndata: {\"type\":\"session.item.done\"}\n\n"
  IDLE = "event: session.idle\ndata: {\"type\":\"session.idle\"}\n\n"

  # An event stream answer sent in chunked encoding, one chunk per frame, so
  # a reader that stops after the first frame leaves the rest unread.
  def chunked_sse(*frames)
    chunks = frames.map { |frame| "#{frame.bytesize.to_s(16)}\r\n#{frame}\r\n" }.join
    "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n#{chunks}0\r\n\r\n"
  end
end
