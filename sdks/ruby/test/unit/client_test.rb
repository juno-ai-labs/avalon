# frozen_string_literal: true

require "test_helper"
require "pp"

class ClientConfigurationTest < Minitest::Test
  KEY = "rk_live_do_not_print_me"

  def setup
    @saved = ENV.to_h.slice("RALLY_API_KEY", "RALLY_BASE_URL")
    ENV.delete("RALLY_API_KEY")
    ENV.delete("RALLY_BASE_URL")
  end

  def teardown
    ENV.delete("RALLY_API_KEY")
    ENV.delete("RALLY_BASE_URL")
    ENV.update(@saved)
  end

  def test_without_a_base_url_construction_fails_naming_both_ways_to_set_it
    error = assert_raises(Rally::ConfigurationError) { Rally::Client.new(api_key: KEY) }

    assert_equal "No Rally base URL. Pass base_url: to Rally::Client.new, or set the RALLY_BASE_URL environment variable.", error.message
  end

  def test_without_an_api_key_construction_fails_naming_both_ways_to_set_it
    error = assert_raises(Rally::ConfigurationError) { Rally::Client.new(base_url: "https://rally.example.com") }

    assert_equal "No Rally API key. Pass api_key: to Rally::Client.new, or set the RALLY_API_KEY environment variable.", error.message
  end

  # A caller that rescues Rally::Error catches a client it could not make.
  def test_a_configuration_failure_is_a_rally_error_with_no_status
    error = assert_raises(Rally::Error) { Rally::Client.new(api_key: KEY) }

    assert_equal [Rally::ConfigurationError, nil], [error.class, error.status]
  end

  def test_reads_both_settings_from_the_environment
    ENV["RALLY_API_KEY"] = KEY
    ENV["RALLY_BASE_URL"] = "https://env.example.com/"

    assert_equal "https://env.example.com", Rally::Client.new.base_url
  end

  def test_an_option_wins_over_the_environment
    ENV["RALLY_BASE_URL"] = "https://env.example.com"

    assert_equal "https://option.example.com/rally", Rally::Client.new(api_key: KEY, base_url: "https://option.example.com/rally/").base_url
  end

  def test_a_blank_option_falls_back_to_the_environment
    ENV["RALLY_BASE_URL"] = "https://env.example.com"

    assert_equal "https://env.example.com", Rally::Client.new(api_key: KEY, base_url: "  ").base_url
  end

  def test_refuses_a_base_url_that_is_not_http
    error = assert_raises(Rally::ConfigurationError) { Rally::Client.new(api_key: KEY, base_url: "rally.example.com") }

    assert_equal "The Rally base URL must be an absolute http or https URL, such as https://rally.example.com.", error.message
  end

  def test_retries_and_timeout_have_no_default
    client = Rally::Client.new(api_key: KEY, base_url: "https://rally.example.com")

    assert_equal [nil, 0, nil], [client.timeout, client.max_retries, client.retry_delay]
  end

  def test_a_retry_delay_max_below_initial_is_raised_to_it
    client = Rally::Client.new(api_key: KEY, base_url: "https://rally.example.com", retry_delay: { initial: 2, max: 1 })

    assert_equal({ initial: 2, max: 2 }, client.retry_delay)
  end

  def test_refuses_a_retry_delay_that_is_not_initial_and_max
    error = assert_raises(ArgumentError) { Rally::Client.new(api_key: KEY, base_url: "https://rally.example.com", retry_delay: 1) }

    assert_equal "retry_delay: must be { initial:, max: } in seconds, each zero or more, or nil.", error.message
  end

  def test_refuses_a_negative_retry_count
    assert_raises(ArgumentError) { Rally::Client.new(api_key: KEY, base_url: "https://rally.example.com", max_retries: -1) }
  end

  def test_inspecting_the_client_never_shows_the_key
    client = Rally::Client.new(api_key: KEY, base_url: "https://rally.example.com")
    shown = [client.inspect, client.pretty_inspect, client.responses.inspect, client.sessions.events.inspect,
             client.instance_variables.map { |name| client.instance_variable_get(name).inspect }.join]

    shown.each { |text| refute_includes text, KEY }
    assert_equal "#<Rally::Client base_url=\"https://rally.example.com\">", client.inspect
  end
end

class TransportURLTest < Minitest::Test
  def transport(base_url)
    defaults = Rally::RequestSettings.build(timeout: nil, max_retries: nil, retry_delay: nil, headers: {})
    Rally::Transport.new(base_url: base_url, api_key: "k", defaults: defaults)
  end

  def test_joins_the_base_path_and_the_route
    assert_equal "https://h.example.com/prefix/v1/sessions", transport("https://h.example.com/prefix/").url("/v1/sessions").to_s
  end

  def test_leaves_out_nil_query_parameters
    assert_equal "http://127.0.0.1:8787/v1/sessions/s/events?limit=5",
                 transport("http://127.0.0.1:8787").url("/v1/sessions/s/events", { after: nil, limit: 5 }).to_s
  end

  def test_escapes_a_path_segment
    assert_equal "a%20b%2Fc%3F%C3%A9_-.~", Rally::Transport.escape_segment("a b/c?\u00e9_-.~")
  end

  def test_a_session_id_must_be_a_non_empty_string
    client = Rally::Client.new(api_key: "k", base_url: "http://127.0.0.1:1")

    error = assert_raises(ArgumentError) { client.sessions.retrieve("") }
    assert_equal "session_id must be a non-empty String.", error.message
  end
end

class BackoffTest < Minitest::Test
  # Answers +rand+ with a fixed share, so the wait is a known number.
  Share = Data.define(:value) do
    def rand
      value
    end
  end

  DELAY = { initial: 0.5, max: 3 }.freeze

  def backoff(retry_index, delay = DELAY, share = 1.0)
    Rally::RequestSettings.backoff(retry_index, delay, Share.new(share))
  end

  def test_the_ceiling_doubles_with_each_retry
    assert_equal([0.5, 1.0, 2.0], [0, 1, 2].map { |index| backoff(index) })
  end

  def test_the_ceiling_never_passes_max
    assert_equal [3, 3], [backoff(3), backoff(200)]
  end

  def test_the_wait_is_a_random_share_of_the_ceiling
    assert_in_delta 0.25, backoff(1, DELAY, 0.25)
  end

  def test_without_a_delay_a_retry_is_sent_at_once
    assert_equal [0, 0], [backoff(4, nil), backoff(4, { initial: 0, max: 5 })]
  end
end
