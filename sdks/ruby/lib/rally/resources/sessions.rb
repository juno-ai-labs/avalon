# frozen_string_literal: true

require "securerandom"

module Rally
  module Resources
    # Shared by the session resources.
    module Paths
      private

      def segment(name, value)
        raise ArgumentError, "#{name} must be a non-empty String." unless value.is_a?(String) && !value.empty?

        Transport.escape_segment(value)
      end

      def session_path(session_id)
        "/v1/sessions/#{segment('session_id', session_id)}"
      end
    end

    # +/v1/sessions+: Rally keeps the conversation. Every method takes
    # +request_options:+ (+timeout+, +max_retries+, +retry_delay+,
    # +headers+), which overrides the client's settings for that call and is
    # not sent.
    class Sessions
      include Paths

      # +PUT+ and +DELETE /v1/sessions/{id}/participants/{participant_id}+.
      attr_reader :participants
      # +POST+ and +GET /v1/sessions/{id}/events+.
      attr_reader :events

      def initialize(transport)
        @transport = transport
        @participants = Participants.new(transport)
        @events = Events.new(transport)
      end

      # Creates a session. +agent+ is +{model:, instructions:, tools:,
      # addressing:}+; the other keywords (+participants+, +items+,
      # +budget+, +metadata+) are sent as written.
      #
      # Never retried, whatever +max_retries+ says: Rally cannot tell a repeat
      # from a new request, so a retry after a lost answer would create a
      # second session.
      def create(agent:, request_options: nil, **params)
        Session.new(@transport.request("POST", "/v1/sessions", body: { agent: agent, **params },
                                                               options: { **(request_options || {}), max_retries: 0 }))
      end

      def retrieve(session_id, request_options: nil)
        Session.new(@transport.request("GET", session_path(session_id), options: request_options))
      end

      # Changes +agent+, +budget+ (+nil+ removes it) or +metadata+. Returns a
      # +Rally::SessionUpdated+: the session and the events the update stored.
      def update(session_id, request_options: nil, **params)
        SessionUpdated.new(@transport.request("POST", session_path(session_id), body: params, options: request_options))
      end

      def delete(session_id, request_options: nil)
        SessionDeleted.new(@transport.request("DELETE", session_path(session_id), options: request_options))
      end

      def inspect
        "#<#{self.class.name}>"
      end
    end

    # A session's participants.
    class Participants
      include Paths

      def initialize(transport)
        @transport = transport
      end

      # Adds the participant, or replaces the one with this id. The other
      # keywords (+instructions+, +tools+, +metadata+) are sent as written.
      def put(session_id, participant_id, name:, request_options: nil, **params)
        path = "#{session_path(session_id)}/participants/#{segment('participant_id', participant_id)}"
        Participant.new(@transport.request("PUT", path, body: { name: name, **params }, options: request_options))
      end

      def delete(session_id, participant_id, request_options: nil)
        path = "#{session_path(session_id)}/participants/#{segment('participant_id', participant_id)}"
        ParticipantDeleted.new(@transport.request("DELETE", path, options: request_options))
      end

      def inspect
        "#<#{self.class.name}>"
      end
    end

    # A session's event log.
    class Events
      include Paths

      def initialize(transport)
        @transport = transport
      end

      # Posts events (+session.input.message+, +session.input.tool_result+,
      # +session.input.respond+, +session.input.cancel+) and returns what
      # the request stored and ran, as a +Rally::EventList+, once the turn
      # it started has finished or is waiting.
      def create(session_id, events:, request_options: nil)
        settings = @transport.settings(request_options)
        EventList.new(@transport.request("POST", "#{session_path(session_id)}/events",
                                         body: { events: with_ids(events, settings) }, options: settings))
      end

      # Posts events and streams the turn as it runs: stored events, plus
      # live +session.item.added+ and +session.turn.output_text.delta+.
      # With a block, yields each +Rally::SessionEvent+ and closes the
      # connection when the block is done or raises; without one, returns a
      # +Rally::Stream+ of them.
      #
      #   rally.sessions.events.stream(session.id, events: [message]) do |event|
      #     print event.delta if event.is_a?(Rally::SessionEvents::OutputTextDelta)
      #   end
      def stream(session_id, events:, request_options: nil, &)
        settings = @transport.settings(request_options)
        source = @transport.stream("POST", "#{session_path(session_id)}/events",
                                   body: { events: with_ids(events, settings) }, options: settings)
        Stream.open(source, event_class: SessionEvent, &)
      end

      # A page of the log, as a +Rally::EventPage+: the stored events with a
      # sequence above +after+, at most +limit+ of them (500 when left out).
      # +page.each+ reads the page; +page.auto_paging_each+ reads on to the
      # end of the log, a page at a time.
      def list(session_id, after: nil, limit: nil, request_options: nil)
        answer = @transport.request("GET", "#{session_path(session_id)}/events", query: { after: after, limit: limit },
                                                                                 options: request_options)
        EventPage.new(answer) { |last| list(session_id, after: last, limit: limit, request_options: request_options) }
      end

      def inspect
        "#<#{self.class.name}>"
      end

      private

      # With retries on, an event without an id gets one, so the server
      # stores a retried post once. Otherwise the events go as written.
      def with_ids(events, settings)
        return events if settings.max_retries.zero? || !events.is_a?(Array)

        events.map do |event|
          next event unless event.is_a?(Hash) && !event.key?(:id) && !event.key?("id")

          event.merge((event.keys.first.is_a?(String) ? "id" : :id) => "evt_#{SecureRandom.hex(12)}")
        end
      end
    end
  end
end
