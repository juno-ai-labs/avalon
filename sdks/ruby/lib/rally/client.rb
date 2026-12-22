# frozen_string_literal: true

module Rally
  # The Rally client.
  #
  #   rally = Rally::Client.new(base_url: "https://rally.example.com", api_key: ENV["RALLY_API_KEY"])
  #   puts rally.responses.create(model: "openai/gpt-5-mini", input: "Hello").output_text
  #
  # A client is safe to share between threads.
  class Client
    # The server's root URL, without +/v1+.
    attr_reader :base_url
    # +POST /v1/responses+ and its compact route.
    attr_reader :responses
    # +/v1/sessions+, with +sessions.participants+ and +sessions.events+.
    attr_reader :sessions

    # +api_key+ defaults to +RALLY_API_KEY+ and +base_url+ to
    # +RALLY_BASE_URL+. There is no default base URL: Rally is self-hosted
    # first, so a client without one raises +Rally::ConfigurationError+.
    #
    # +timeout+, +max_retries+ and +retry_delay+ have no default: without
    # them a call makes one attempt and waits as long as the server takes.
    #
    # +timeout+ is in seconds. For a JSON answer it bounds the connect, the
    # write, and each wait for the answer; for a stream it bounds the wait
    # for the answer's headers, and the events after them may take as long
    # as the turn does.
    #
    # +max_retries+ retries a failed connection, a timeout, and a 408, 429
    # or 5xx answer, after the wait a Retry-After header asks for, else
    # after +retry_delay+: a random wait up to a ceiling that starts at
    # +initial+ seconds and doubles with each retry, never past +max+. With
    # retries on, each session event posted without an +id+ gets one, so the
    # server stores a retried post once. A stream is retried only until its
    # headers arrive.
    #
    # Each call takes +request_options:+ with +timeout+, +max_retries+,
    # +retry_delay+ and +headers+, which override the client's for that call.
    def initialize(api_key: nil, base_url: nil, timeout: nil, max_retries: nil, retry_delay: nil, default_headers: {})
      api_key = present(api_key) || present(ENV.fetch("RALLY_API_KEY", nil))
      unless api_key
        raise ConfigurationError,
              "No Rally API key. Pass api_key: to Rally::Client.new, or set the RALLY_API_KEY environment variable."
      end

      base_url = present(base_url) || present(ENV.fetch("RALLY_BASE_URL", nil))
      unless base_url
        raise ConfigurationError,
              "No Rally base URL. Pass base_url: to Rally::Client.new, or set the RALLY_BASE_URL environment variable."
      end

      defaults = RequestSettings.build(timeout: timeout, max_retries: max_retries, retry_delay: retry_delay,
                                       headers: default_headers)
      @transport = Transport.new(base_url: base_url, api_key: api_key, defaults: defaults)
      @base_url = @transport.base_uri.to_s
      @responses = Resources::Responses.new(@transport)
      @sessions = Resources::Sessions.new(@transport)
    end

    # Seconds each attempt may wait (see +new+), or +nil+ for no limit.
    def timeout
      @transport.defaults.timeout
    end

    # How many times a failed call is tried again (0: one attempt).
    def max_retries
      @transport.defaults.max_retries
    end

    # The wait before a retry Rally gave no Retry-After for, as
    # +{initial:, max:}+ in seconds, or +nil+ to retry at once.
    def retry_delay
      @transport.defaults.retry_delay
    end

    # Closes the connections the client keeps for reuse.
    def close
      @transport.close
    end

    def inspect
      "#<#{self.class.name} base_url=#{@base_url.inspect}>"
    end

    private

    def present(value)
      value = value.to_s.strip
      value.empty? ? nil : value
    end
  end
end
