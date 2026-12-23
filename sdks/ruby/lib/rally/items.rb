# frozen_string_literal: true

module Rally
  # One Responses item: a message, a tool call, a tool result, or one of
  # Rally's own. +Item.coerce+ picks the class by +type+; an item type this
  # version does not name arrives as a plain +Item+ with all its fields.
  class Item < Model
    # Item classes by wire +type+.
    TYPES = {} # rubocop:disable Style/MutableConstant -- filled by .item_type below

    field :type
    field :id

    class << self
      # The item model for a Hash, by its +type+. A message written without
      # +type+ (only +role+) is a message.
      def coerce(value)
        return value unless value.is_a?(Hash)

        type = value["type"] || value[:type] || ((value.key?("role") || value.key?(:role)) && "message")
        TYPES.fetch(type, Item).new(value)
      end

      private

      def item_type(name)
        TYPES[name] = self
      end
    end

    # +true+ when the item names the participant it acted for: in a
    # multi-person request, +on_behalf_of+ is present even when it is +nil+.
    def on_behalf_of?
      key?(:on_behalf_of)
    end
  end

  module Items
    # A message from a person (+role: "user"+, with its +author+) or from the
    # agent (+role: "assistant"+). +content+ is a String or a list of parts.
    class Message < Item
      item_type "message"
      field :role
      field :status
      field :content
      field :author
      field :delivery
    end

    # A function tool call handed back to the developer to run.
    # +arguments+ is a JSON string; +on_behalf_of+ is the participant it acts
    # for, and must be sent back unchanged with the call.
    class FunctionCall < Item
      item_type "function_call"
      field :call_id
      field :name
      field :arguments
      field :status
      field :on_behalf_of
      # The +call_id+ of the Code Mode program that made this call, or +nil+.
      field :parent_id
    end

    # The result of a function call.
    class FunctionCallOutput < Item
      item_type "function_call_output"
      field :call_id
      field :output
      field :is_error
      field :parent_id

      # Whether the function failed.
      def error?
        is_error == true
      end
    end

    # An MCP tool call Rally ran for +on_behalf_of+. +credential+ says whose
    # token it used: +"participant"+ (the acting person's own) or +"shared"+
    # (a tool given to the agent, with one token for everyone).
    class McpCall < Item
      item_type "mcp_call"
      field :call_id
      field :server_label
      field :name
      field :arguments
      field :on_behalf_of
      field :credential
      # The +call_id+ of the Code Mode program that made this call, or +nil+.
      field :parent_id
      field :output
      field :error
    end

    # Rally's answer when the newest message was for the people, not the
    # agent. +reason+ is +"people"+, +"unclear"+, +"forced"+,
    # +"budget_reached"+ or +"insufficient_credits"+.
    class NoReply < Item
      item_type "rally:no_reply"
      field :reason
      field :message_id
    end

    # A tool call Rally refused, because the acting participant may not use
    # the tool. +message+ names the owner, so the person who may ask can.
    class RefusedCall < Item
      item_type "rally:refused_call"
      field :call_id
      field :name
      field :arguments
      field :on_behalf_of
      field :code
      field :message
    end

    # A compacted transcript: send it back in place of what it replaced.
    class Compaction < Item
      item_type "compaction"
      field :encrypted_content
    end

    # A Code Mode program Rally ran in a session.
    class CodeCall < Item
      item_type "rally:code_call"
      field :call_id
      field :status
      field :code
      field :output
      field :is_error
      field :on_behalf_of

      # Whether the program failed.
      def error?
        is_error == true
      end
    end
  end
end
