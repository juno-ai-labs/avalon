# frozen_string_literal: true

require "test_helper"
require "json"
require "support/fake_http"

# Reading a session's log across pages, against a scripted HTTP server.
class PaginationTest < Minitest::Test
  JSON_HEADERS = { "content-type" => "application/json" }.freeze

  def teardown
    @server&.stop
  end

  def page(sequences, has_more:)
    data = sequences.map { |sequence| { type: "session.idle", id: "evt_#{sequence}", sequence: sequence } }
    [200, JSON_HEADERS, JSON.generate(object: "list", data: data, last_sequence: sequences.last, has_more: has_more)]
  end

  def client(*answers)
    @server = FakeHTTP.new(answers)
    Rally::Client.new(api_key: "rk_unit", base_url: @server.url)
  end

  def paths
    @server.requests.map(&:path)
  end

  def test_each_reads_only_the_page_itself
    rally = client(page([1, 2], has_more: true))

    listed = rally.sessions.events.list("sess_1", limit: 2)

    assert_instance_of Rally::EventPage, listed
    assert_equal [[1, 2], true, 2], [listed.map(&:sequence), listed.next_page?, listed.last_sequence]
    assert_equal ["/v1/sessions/sess_1/events?limit=2"], paths
  end

  def test_auto_paging_each_reads_to_the_end_of_the_log_a_page_at_a_time
    rally = client(page([2, 3], has_more: true), page([4, 5], has_more: false))
    sequences = []

    rally.sessions.events.list("sess_1", after: 1, limit: 2).auto_paging_each { |event| sequences << event.sequence }

    assert_equal [2, 3, 4, 5], sequences
    assert_equal ["/v1/sessions/sess_1/events?after=1&limit=2", "/v1/sessions/sess_1/events?after=3&limit=2"], paths
  end

  def test_auto_paging_each_without_a_block_is_an_enumerator_that_fetches_a_page_when_it_reaches_it
    rally = client(page([1, 2], has_more: true), page([3], has_more: false))

    events = rally.sessions.events.list("sess_1").auto_paging_each

    assert_equal [1, 2], events.first(2).map(&:sequence)
    assert_equal 1, @server.requests.size
    assert_equal [1, 2, 3], events.map(&:sequence)
  end

  def test_the_pages_after_the_first_keep_its_request_options
    rally = client(page([1], has_more: true), page([2], has_more: false))

    rally.sessions.events.list("sess_1", request_options: { headers: { "x-trace" => "abc" } }).auto_paging_each.to_a

    assert_equal(%w[abc abc], @server.requests.map { |request| request.headers["x-trace"] })
  end

  def test_a_later_pages_failure_raises_after_the_events_before_it
    missing = [404, JSON_HEADERS, '{"error":{"code":"session_not_found","message":"No such session."}}']
    rally = client(page([1, 2], has_more: true), missing)
    seen = []

    error = assert_raises(Rally::NotFoundError) do
      rally.sessions.events.list("sess_1").auto_paging_each { |event| seen << event.sequence }
    end

    assert_equal [[1, 2], "session_not_found"], [seen, error.code]
  end

  def test_next_page_after_the_last_page_asks_from_its_last_sequence
    rally = client(page([4, 5], has_more: false), [200, JSON_HEADERS, '{"object":"list","data":[],"last_sequence":5,"has_more":false}'])
    last = rally.sessions.events.list("sess_1", after: 3)

    following = last.next_page

    assert_equal [false, [], 5], [last.next_page?, following.to_a, following.last_sequence]
    assert_equal "/v1/sessions/sess_1/events?after=5", paths.last
  end

  def test_auto_paging_each_ends_on_an_empty_page_that_says_there_is_more
    rally = client([200, JSON_HEADERS, '{"object":"list","data":[],"last_sequence":0,"has_more":true}'])

    events = rally.sessions.events.list("sess_1", limit: 0).auto_paging_each.to_a

    assert_empty events
    assert_equal ["/v1/sessions/sess_1/events?limit=0"], paths
  end

  def test_a_stop_iteration_raised_by_the_block_reaches_the_caller
    rally = client(page([1, 2], has_more: true), page([3], has_more: false))
    seen = []

    assert_raises(StopIteration) do
      rally.sessions.events.list("sess_1").auto_paging_each do |event|
        seen << event.sequence
        raise StopIteration if event.sequence == 2
      end
    end

    assert_equal [1, 2], seen
  end
end
