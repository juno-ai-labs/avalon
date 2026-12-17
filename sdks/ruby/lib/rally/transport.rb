# frozen_string_literal: true

require "json"
require "net/http"
require "openssl"
require "time"
require "uri"
require "zlib"

module Rally
  # Sends requests to Rally over net/http: JSON in and out, or a streamed
  # body. It keeps idle connections for reuse, so a call after the first
  # skips the TCP and TLS handshakes. TLS is left to Ruby's OpenSSL
  # defaults: no version or key-exchange group is pinned, so post-quantum
  # hybrid key exchange is used wherever the linked OpenSSL offers it.
  #
  # @api private
  class Transport
    # Failures before a whole answer that a retry may fix: the connection,
    # TLS, an answer that is not HTTP, or a compressed body that does not
    # inflate.
    CONNECTION_ERRORS = [
      EOFError, IOError, SocketError, SystemCallError, OpenSSL::SSL::SSLError,
      Net::HTTPBadResponse, Net::HTTPHeaderSyntaxError, Net::ProtocolError, Zlib::Error
    ].freeze
    TIMEOUT_ERRORS = [Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout].freeze
    RETRYABLE_STATUSES = [408, 429].freeze

    # Holds the API key so that no +inspect+, +pp+ or error shows it.
    class Secret
      def initialize(value)
        @value = value
        freeze
      end

      def reveal
        @value
      end

      def inspect
        "[REDACTED]"
      end
      alias to_s inspect
    end

    # The base URI, and the client's +RequestSettings+.
    attr_reader :base_uri, :defaults

    # +random+ answers +rand+ with a Float in [0, 1), for the jitter of a
    # retry delay; a test passes its own.
    def initialize(base_url:, api_key:, defaults:, random: Random)
      @base_uri = self.class.parse_base_url(base_url)
      @api_key = Secret.new(api_key)
      @defaults = defaults
      @random = random
      @idle = []
      @lock = Mutex.new
    end

    # The settings for one call: the client's, with +options+ (the call's
    # +request_options:+, or +nil+) in their place.
    def settings(options = nil)
      options.is_a?(RequestSettings) ? options : @defaults.merge(options)
    end

    # The base URL, checked: an absolute http or https URL. A trailing slash
    # is dropped, and any path is kept as the prefix of every route.
    def self.parse_base_url(value)
      uri = URI.parse(value.to_s.strip)
      unless uri.is_a?(URI::HTTP) && uri.host && !uri.host.empty?
        raise ConfigurationError, "The Rally base URL must be an absolute http or https URL, such as https://rally.example.com."
      end

      uri.path = uri.path.delete_suffix("/")
      uri
    rescue URI::InvalidURIError
      raise ConfigurationError, "The Rally base URL must be an absolute http or https URL, such as https://rally.example.com."
    end

    # Escapes one path segment, such as a session id.
    def self.escape_segment(value)
      value.to_s.b.gsub(/[^A-Za-z0-9\-._~]/n) { |byte| format("%%%02X", byte.ord) }
    end

    # The full URL of a route path, with its query parameters (nil ones
    # left out).
    def url(path, query = nil)
      uri = @base_uri.dup
      uri.path = "#{@base_uri.path}#{path}"
      pairs = (query || {}).compact
      uri.query = pairs.empty? ? nil : URI.encode_www_form(pairs)
      uri
    end

    # Sends a request and returns the parsed JSON object of a 2xx answer.
    # +options+ is the call's +request_options:+, or its +RequestSettings+.
    def request(method, path, body: nil, query: nil, options: nil)
      settings = settings(options)
      uri = url(path, query)
      payload = body.nil? ? nil : JSON.generate(body)
      with_retries(settings) do
        response = checkout(uri, settings.timeout) do |http|
          http.request(build(method, uri, payload, "application/json", settings.headers))
        end
        [response, response.is_a?(Net::HTTPSuccess) ? -> { parse_json(response) } : nil]
      end
    end

    # Sends a request whose answer is a server-sent event stream, and returns
    # its body once Rally has accepted it, as a source for +Rally::Stream+.
    # The timeout bounds the wait for the answer's headers, not the stream.
    def stream(method, path, body:, options: nil)
      settings = settings(options)
      uri = url(path)
      payload = JSON.generate(body)
      with_retries(settings) do
        http = connection(uri, settings.timeout)
        source = StreamSource.new(self, http, build(method, uri, payload, "text/event-stream", settings.headers))
        response = source.open
        [response, response.is_a?(Net::HTTPSuccess) ? -> { event_stream(response, source) } : nil]
      end
    end

    # Closes every idle connection.
    def close
      connections = @lock.synchronize { @idle.slice!(0..) }
      connections.each { |http| finish(http) }
    end

    # Puts a connection whose last answer was read in full back for reuse.
    def checkin(http)
      @lock.synchronize { @idle.push(http) } if http.started?
    end

    def finish(http)
      http.finish if http.started?
    rescue IOError
      nil
    end

    def inspect
      "#<#{self.class.name} #{@base_uri}>"
    end

    private

    # Runs one attempt per pass: the block returns the answer and, for a
    # 2xx, a thunk for the result. A failure is retried when retries are on
    # and it is one a retry may fix, after the wait a Retry-After header asks
    # for, else the backoff of +retry_delay+.
    def with_retries(settings, &block)
      retries = 0
      loop do
        response, result, failure = attempt(&block)
        return result.call if result

        wait = retry_wait(settings, retries, response, failure)
        sleep(wait) if wait.positive?
        retries += 1
      end
    end

    # Seconds to wait before the next attempt, or raises the failure when it
    # is not retried.
    def retry_wait(settings, retries, response, failure)
      last = retries >= settings.max_retries
      if failure
        raise response, cause: failure if last

        return RequestSettings.backoff(retries, settings.retry_delay, @random)
      end
      raise error_for(response) if last || !retryable_status?(response.code.to_i)

      retry_after(response) || RequestSettings.backoff(retries, settings.retry_delay, @random)
    end

    # The block's answer and result, or a connection failure as a
    # +Rally::Error+ and the runtime's exception.
    def attempt
      yield
    rescue *TIMEOUT_ERRORS => e
      [APITimeoutError.new("Rally did not answer in time: #{e.message}"), nil, e]
    rescue *CONNECTION_ERRORS => e
      [APIConnectionError.new("Could not reach Rally at #{@base_uri.host}: #{e.message}"), nil, e]
    end

    # The source, once the answer is known to be an event stream. A session
    # stream has no final event, so a JSON answer read as a stream would
    # look like an empty turn rather than fail.
    def event_stream(response, source)
      return source if response["content-type"].to_s.start_with?("text/event-stream")

      source.close
      raise APIStatusError.new("Rally answered #{response['content-type'] || 'a body'}, not an event stream.",
                               status: response.code.to_i)
    end

    def error_for(response)
      body = response.body
      APIStatusError.from_response(response.code.to_i, body)
    end

    def retryable_status?(status)
      RETRYABLE_STATUSES.include?(status) || status >= 500
    end

    # Seconds a Retry-After header asks for, a number or an HTTP date, or
    # +nil+ when there is none to read.
    def retry_after(response)
      value = response["retry-after"].to_s.strip
      return nil if value.empty?
      return [Float(value), 0].max if value.match?(/\A\d+(\.\d+)?\z/)

      [Time.httpdate(value) - Time.now, 0].max
    rescue ArgumentError
      nil
    end

    def parse_json(response)
      JSON.parse(response.body.to_s)
    rescue JSON::ParserError
      raise APIStatusError.new("Rally answered #{response.code} with a body that is not JSON.", status: response.code.to_i)
    end

    def build(method, uri, payload, accept, headers)
      request = Net::HTTPGenericRequest.new(method, !payload.nil?, true, uri.request_uri)
      headers.each { |name, value| request[name] = value }
      request["authorization"] = "Bearer #{@api_key.reveal}"
      request["accept"] = accept
      request["user-agent"] = "rally-sdk-ruby/#{VERSION} ruby/#{RUBY_VERSION}"
      if payload
        request["content-type"] = "application/json"
        request.body = payload
      end
      request
    end

    def checkout(uri, timeout)
      http = connection(uri, timeout)
      begin
        result = yield http
      rescue StandardError
        finish(http)
        raise
      end
      checkin(http)
      result
    end

    # An idle connection, or a new one, with this call's timeout for each
    # connect, read and write. net/http's own retry of idempotent requests
    # is off, so a call makes exactly the attempts asked for.
    def connection(uri, timeout)
      http = @lock.synchronize { @idle.pop }
      unless http
        http = Net::HTTP.new(uri.host, uri.port)
        http.use_ssl = uri.scheme == "https"
        http.max_retries = 0
      end
      http.open_timeout = timeout
      http.read_timeout = timeout
      http.write_timeout = timeout
      http.start unless http.started?
      http
    end
  end

  # The body of a streamed answer, read chunk by chunk. net/http reads a
  # body only inside +request+'s block, so the request runs in an
  # Enumerator (a Fiber) that hands out the answer first, then each chunk.
  # A Fiber cannot be resumed from another thread, so the body is read on
  # the thread that sent the request.
  #
  # @api private
  class StreamSource
    def initialize(transport, http, request)
      @transport = transport
      @http = http
      @thread = Thread.current
      @chunks = Enumerator.new do |yielder|
        http.request(request) do |response|
          yielder << response
          response.read_body { |chunk| yielder << chunk } if response.is_a?(Net::HTTPSuccess)
        end
      end
      @done = false
    end

    # Sends the request and returns the answer, before its body is read. A
    # non-2xx answer's body is read here, for the error. Once a stream's
    # headers are in, the timeout no longer applies: a turn may go quiet for
    # longer than it while a tool runs.
    def open
      response = @chunks.next
      if response.is_a?(Net::HTTPSuccess)
        @http.read_timeout = nil
      else
        finish_body
        close
      end
      response
    rescue StandardError
      close
      raise
    end

    # Yields each chunk of the body. Only the read is translated into a
    # Rally error: whatever the caller's block raises, an IOError or a
    # StopIteration included, reaches the caller unchanged, and the
    # connection goes back for reuse only once its body was read to the end.
    def each
      unless Thread.current.equal?(@thread)
        raise Error, "A Rally stream is read on the thread that made the call; " \
                     "read it there, or make the call on the thread that reads it."
      end

      while (chunk = next_chunk)
        yield chunk
      end
      @done = true
      @transport.checkin(@http)
    end

    def close
      @transport.finish(@http) unless @done
      @done = true
    end

    private

    # The next chunk of the body, or nil at its end.
    def next_chunk
      @chunks.next
    rescue StopIteration
      nil
    rescue *Transport::TIMEOUT_ERRORS => e
      raise APITimeoutError, "Rally stopped sending the stream: #{e.message}"
    rescue *Transport::CONNECTION_ERRORS => e
      raise APIConnectionError, "The connection to Rally failed during the stream: #{e.message}"
    end

    # Lets the request's block run to its end, which reads an error body.
    def finish_body
      @chunks.next
    rescue StopIteration
      nil
    end
  end
end
