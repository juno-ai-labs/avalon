# frozen_string_literal: true

require "json"

module Rally
  # A stream of typed events from one of Rally's two streamed routes. It is
  # an +Enumerable+: iterate it with +each+ and a block, or call +each+
  # without one for an +Enumerator+ (+stream.each.lazy+ and the rest).
  #
  # The request is accepted before the stream is returned, so a refused
  # request raises from the call, not from the loop. An +error+ or
  # +response.failed+ event raises +Rally::StreamError+, and so does a
  # response stream that ends before its final event, or any stream cut off
  # in the middle of an event. Leaving the loop early, or
  # calling +close+, closes the connection. A stream can be read once, on
  # the thread that created it.
  class Stream
    include Enumerable

    # +source+ yields the body's chunks from +each+ and has +close+.
    # +event_class+ types each event (+ResponseEvent+ or +SessionEvent+).
    # +terminal+ is the event types that end the stream, or +nil+ when the
    # route has none.
    def initialize(source, event_class:, terminal: nil)
      @source = source
      @event_class = event_class
      @terminal = terminal
      @read = false
    end

    # A stream over +source+, as +File.open+ gives a file: with a block, it
    # yields each event and closes the connection when the block is done or
    # raises, and returns the stream; without one, it returns the stream to
    # read with +each+.
    def self.open(source, event_class:, terminal: nil, &block)
      stream = new(source, event_class: event_class, terminal: terminal)
      block ? stream.each(&block) : stream
    end

    # Yields each event, or returns an +Enumerator+ without a block. The
    # connection is opened by the call that made the stream and read only
    # here, so the enumerator holds it open until it is read or closed.
    def each(&block)
      block ? read(&block) : enum_for(:each)
    end

    def close
      @source.close
    end

    def inspect
      "#<#{self.class.name} #{@event_class.name}>"
    end

    private

    def read
      raise StreamError, "This stream was already read; a stream can be read once." if @read

      @read = true
      ended = false
      decoder = SSEDecoder.new
      @source.each do |chunk|
        decoder.decode(chunk).each do |sse|
          event = build(sse)
          ended = true if @terminal&.include?(event.type)
          yield event
        end
      end
      decoder.finish
      raise StreamError, "The stream ended before Rally sent its final event." if @terminal && !ended

      self
    ensure
      close
    end

    def build(sse)
      payload = parse(sse.data)
      payload["type"] ||= sse.event
      raise_failure(payload)
      @event_class.coerce(payload)
    end

    def parse(data)
      payload = JSON.parse(data)
      raise StreamError, "Rally sent a stream event that is not a JSON object." unless payload.is_a?(Hash)

      payload
    rescue JSON::ParserError
      raise StreamError, "Rally sent a stream event that is not JSON."
    end

    # An +error+ event (Rally's +{error: {code, message}}+ or the Responses
    # +{code, message, param}+) or a +response.failed+ event.
    def raise_failure(payload)
      failure =
        case payload["type"]
        when "error" then payload["error"].is_a?(Hash) ? payload["error"] : payload
        when "response.failed" then payload.dig("response", "error") || {}
        end
      return unless failure

      failure = {} unless failure.is_a?(Hash)
      raise StreamError.new(
        failure["message"].is_a?(String) ? failure["message"] : "Rally failed the stream.",
        type: failure["type"], code: failure["code"], param: failure["param"]
      )
    end
  end
end
