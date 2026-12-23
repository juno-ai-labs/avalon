# frozen_string_literal: true

module Rally
  # One server-sent event, or one stored session event. +Event.coerce+ picks
  # the class by +type+ from a registry; a type this version does not name
  # arrives as the registry's base class with all its fields.
  class Event < Model
    # Event classes by wire +type+. Each family (+ResponseEvent+,
    # +SessionEvent+) has its own, since both name an +error+ event.
    TYPES = {}.freeze

    field :type

    class << self
      def coerce(value)
        return value unless value.is_a?(Hash)

        self::TYPES.fetch(value["type"] || value[:type], self).new(value)
      end

      private

      def event_type(name)
        self::TYPES[name] = self
      end
    end
  end

  # An event of a streamed +POST /v1/responses+: the OpenAI Responses
  # streaming events. Rally's addressing decision is on the response each
  # lifecycle event carries, from +response.created+ on.
  class ResponseEvent < Event
    TYPES = {} # rubocop:disable Style/MutableConstant -- filled by each event class

    field :sequence_number
  end

  # The streamed response events by name.
  module ResponseEvents
    # Carries the response as it stands: created, in progress, or final.
    class ResponseState < ResponseEvent
      field :response, Response
    end

    class Created < ResponseState
      event_type "response.created"
    end

    class InProgress < ResponseState
      event_type "response.in_progress"
    end

    # The final event of a finished response.
    class Completed < ResponseState
      event_type "response.completed"
    end

    # The final event of a response that stopped early; see
    # +response.incomplete_details+.
    class Incomplete < ResponseState
      event_type "response.incomplete"
    end

    # Never yielded: the stream raises +Rally::StreamError+ with its code.
    class Failed < ResponseState
      event_type "response.failed"
    end

    class OutputItemAdded < ResponseEvent
      event_type "response.output_item.added"
      field :output_index
      field :item, Item
    end

    class OutputItemDone < ResponseEvent
      event_type "response.output_item.done"
      field :output_index
      field :item, Item
    end

    class ContentPartAdded < ResponseEvent
      event_type "response.content_part.added"
      field :item_id
      field :output_index
      field :content_index
      field :part
    end

    class ContentPartDone < ResponseEvent
      event_type "response.content_part.done"
      field :item_id
      field :output_index
      field :content_index
      field :part
    end

    # A piece of a message's text.
    class OutputTextDelta < ResponseEvent
      event_type "response.output_text.delta"
      field :item_id
      field :output_index
      field :content_index
      field :delta
      field :logprobs
    end

    class OutputTextDone < ResponseEvent
      event_type "response.output_text.done"
      field :item_id
      field :output_index
      field :content_index
      field :text
      field :logprobs
    end

    class FunctionCallArgumentsDelta < ResponseEvent
      event_type "response.function_call_arguments.delta"
      field :item_id
      field :output_index
      field :delta
    end

    class FunctionCallArgumentsDone < ResponseEvent
      event_type "response.function_call_arguments.done"
      field :item_id
      field :output_index
      field :arguments
    end

    # Never yielded: the stream raises +Rally::StreamError+ with its code.
    class Error < ResponseEvent
      event_type "error"
      field :code
      field :message
      field :param
    end
  end

  # An event in a session's log, or a live event of a streamed turn. Stored
  # events have an +id+ and a +sequence+; live ones (+session.item.added+,
  # +session.turn.output_text.delta+) are sent only while streaming and
  # have neither.
  class SessionEvent < Event
    TYPES = {} # rubocop:disable Style/MutableConstant -- filled by each event class

    field :id
    field :sequence
    field :turn_id
    field :created_at
  end

  # When a turn's function calls must be answered by (Unix seconds).
  class PendingCall < Model
    field :call_id
    field :expires_at
  end

  # What one turn cost, and who it acted for.
  class TurnUsage < Model
    field :cost
    field :input_tokens
    field :output_tokens
    field :participant
  end

  # A participant as a session stores it. MCP tools are listed without their
  # +authorization+ or +headers+: tokens are write-only.
  class Participant < Model
    field :id
    field :object
    field :name
    field :instructions
    field :tools
    field :metadata
    # The events the change stored (on +participants.put+ only).
    field :events, [SessionEvent]
  end

  # The session events by name.
  module SessionEvents
    # An item stored in the log: a person's message (with its +addressing+),
    # the agent's message, a tool call or result, or +rally:no_reply+.
    class ItemDone < SessionEvent
      event_type "session.item.done"
      field :item, Item
      field :addressing, Addressing
    end

    # Live: an item the turn started.
    class ItemAdded < SessionEvent
      event_type "session.item.added"
      field :item, Item
    end

    # Live: a piece of the agent's message text.
    class OutputTextDelta < SessionEvent
      event_type "session.turn.output_text.delta"
      field :item_id
      field :delta
    end

    class TurnCreated < SessionEvent
      event_type "session.turn.created"
      field :on_behalf_of
      field :message_id
    end

    # The turn waits behind the turn that holds the session (+behind+).
    class TurnQueued < SessionEvent
      event_type "session.turn.queued"
      field :on_behalf_of
      field :message_id
      field :behind
    end

    # The turn ended. +incomplete_details+ is +{"reason" => ...}+ when the
    # model stopped before finishing its answer, and +nil+ otherwise.
    class TurnCompleted < SessionEvent
      event_type "session.turn.completed"
      field :usage, TurnUsage
      field :incomplete_details
    end

    # The turn failed; +error+ holds its +code+ and +message+. A failed turn
    # is an event in the log, not a raised error.
    class TurnFailed < SessionEvent
      event_type "session.turn.failed"
      field :usage, TurnUsage
      field :error
    end

    class TurnCancelled < SessionEvent
      event_type "session.turn.cancelled"
      field :usage, TurnUsage
    end

    class TurnInterrupted < SessionEvent
      event_type "session.turn.interrupted"
      field :usage, TurnUsage
      field :call_ids
    end

    # The turn handed back function calls and waits for their results.
    class RequiresAction < SessionEvent
      event_type "session.requires_action"
      field :call_ids, [PendingCall]
    end

    class InProgress < SessionEvent
      event_type "session.in_progress"
    end

    class Idle < SessionEvent
      event_type "session.idle"
    end

    class BudgetReached < SessionEvent
      event_type "session.budget_reached"
    end

    class ParticipantJoined < SessionEvent
      event_type "session.participant.joined"
      field :participant, Participant
    end

    class ParticipantUpdated < SessionEvent
      event_type "session.participant.updated"
      field :participant, Participant
    end

    class ParticipantLeft < SessionEvent
      event_type "session.participant.left"
      field :participant, Participant
    end

    # An MCP server refused a participant's token.
    class CredentialRejected < SessionEvent
      event_type "session.credential.rejected"
      field :participant_id
      field :server_label
    end

    # A tool result for a call that was not waiting (+reason+ is
    # +"not_waiting"+ or +"overtime"+).
    class ToolResultRejected < SessionEvent
      event_type "session.tool_result.rejected"
      field :call_id
      field :reason
    end

    class MessageRequeued < SessionEvent
      event_type "session.message.requeued"
      field :message_id
    end

    # Never yielded while streaming: the stream raises +Rally::StreamError+.
    class Error < SessionEvent
      event_type "error"
      field :error
    end
  end

  # A session's spend against its +limit+.
  class Budget < Model
    field :limit
    field :used
  end

  # A session's spend, in total and by participant id.
  class SessionUsage < Model
    field :cost
    field :by_participant
  end

  # A session: its agent, participants and status. +agent+ is the agent
  # definition as sent, with MCP tools stripped of their tokens.
  class Session < Model
    field :id
    field :object
    field :status
    field :agent
    field :participants, [Participant]
    field :budget, Budget
    field :usage, SessionUsage
    field :last_sequence
    field :metadata
    field :created_at
  end

  # The answer of +sessions.update+: the session and the events the update
  # stored. A raised budget can start a queued turn there; its events, and
  # any error that stopped it, are only in this answer.
  class SessionUpdated < Session
    field :events, [SessionEvent]
  end

  # The answer of +sessions.delete+.
  class SessionDeleted < Model
    field :id
    field :object
    field :deleted

    def deleted?
      deleted == true
    end
  end

  # The answer of +participants.delete+, with the events it stored.
  class ParticipantDeleted < Model
    field :id
    field :object
    field :deleted
    field :events, [SessionEvent]

    def deleted?
      deleted == true
    end
  end

  # A list of session events: what a post stored and ran (+data+ only), or
  # a page of the log (+data+, +last_sequence+, +has_more+).
  class EventList < Model
    include Enumerable

    field :object
    field :data, [SessionEvent]
    # The sequence to pass as +after+ for the next page.
    field :last_sequence
    field :has_more

    def each(&)
      Array(data).each(&)
    end
  end

  # A page of a session's log, from +sessions.events.list+. +each+ and the
  # other +Enumerable+ methods read this page; +auto_paging_each+ reads from
  # it to the end of the log, fetching each further page when it is reached:
  #
  #   rally.sessions.events.list(session.id).auto_paging_each do |event|
  #     puts "#{event.sequence} #{event.type}"
  #   end
  class EventPage < EventList
    # +next_page+ is called with the sequence to read after.
    def initialize(data = {}, &next_page)
      super(data)
      @next_page = next_page
    end

    # Whether the page was cut at its limit, so more events follow.
    def next_page?
      has_more == true
    end

    # The page after this one, with the same limit. It is empty when
    # +next_page?+ is false and nothing was stored since, so calling it
    # again later reads what the session did in between.
    def next_page
      @next_page.call(last_sequence)
    end

    # Yields every event from this page to the end of the log, or returns
    # an +Enumerator+ of them without a block.
    def auto_paging_each(&block)
      return enum_for(:auto_paging_each) unless block

      page = self
      loop do
        page.each(&block)
        # An empty page has nothing to read on from: with +limit: 0+ it
        # would be asked for again forever.
        break if !page.next_page? || page.data.empty?

        page = page.next_page
      end
    end
  end
end
