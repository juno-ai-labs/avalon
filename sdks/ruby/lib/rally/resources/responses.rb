# frozen_string_literal: true

module Rally
  module Resources
    # +POST /v1/responses+, whole or streamed, and +POST /v1/responses/compact+.
    class Responses
      # The events that end a response stream.
      TERMINAL = %w[response.completed response.incomplete].freeze

      def initialize(transport)
        @transport = transport
      end

      # Creates a response. Every keyword is sent as written: +input+,
      # +instructions+, +tools+ (function tools), +participants+,
      # +addressing+, and any field Rally passes to the model
      # (+temperature+, +reasoning+ and the rest).
      #
      # Returns a +Rally::Response+, or with +stream: true+ a +Rally::Stream+
      # of +Rally::ResponseEvent+s (see +stream+). A block reads a stream, so
      # one given without +stream: true+ raises +ArgumentError+ before
      # anything is sent.
      #
      # +request_options:+ is not sent: its +timeout+, +max_retries+,
      # +retry_delay+ and +headers+ override the client's for this call.
      def create(model:, request_options: nil, **params, &)
        return stream(model: model, request_options: request_options, **params, &) if params[:stream] == true
        raise ArgumentError, "A block reads a stream. Pass stream: true, or call responses.stream." if block_given?

        Response.new(@transport.request("POST", "/v1/responses", body: { model: model, **params }, options: request_options))
      end

      # Creates a response and streams its events, once Rally has accepted
      # the request. With a block, yields each event and closes the
      # connection when the block is done or raises; without one, returns a
      # +Rally::Stream+. The stream ends with +response.completed+ or
      # +response.incomplete+.
      #
      #   rally.responses.stream(model: "openai/gpt-5-mini", input: "Hi") do |event|
      #     print event.delta if event.type == "response.output_text.delta"
      #   end
      def stream(model:, request_options: nil, **params, &)
        source = @transport.stream("POST", "/v1/responses", body: { model: model, **params, stream: true }, options: request_options)
        Stream.open(source, event_class: ResponseEvent, terminal: TERMINAL, &)
      end

      # Compacts a transcript: the answer's +output+ is one +compaction+ item
      # followed by the items kept unchanged. Send it in place of +input+.
      def compact(model:, request_options: nil, **params)
        body = { model: model, **params }
        CompactedResponse.new(@transport.request("POST", "/v1/responses/compact", body: body, options: request_options))
      end

      def inspect
        "#<#{self.class.name}>"
      end
    end
  end
end
