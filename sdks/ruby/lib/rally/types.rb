# frozen_string_literal: true

module Rally
  # The two parts of a response's +cost+.
  class CostDetails < Model
    field :upstream_inference_cost
    field :addressing_cost
  end

  # What a response cost: Open Responses token counts plus Rally's +cost+,
  # split in +cost_details+. +participant+ is who the turn acted for.
  class Usage < Model
    field :input_tokens
    field :input_tokens_details
    field :output_tokens
    field :output_tokens_details
    field :total_tokens
    field :cost
    field :cost_details, CostDetails
    field :participant
  end

  # Whether a message was for the agent: +decision+ is +"agent"+, +"both"+,
  # +"people"+ or +"unclear"+; +source+ is +"model"+, +"forced"+ or
  # +"fallback"+.
  class Addressing < Model
    field :decision
    field :source
    field :model
  end

  # A response from +POST /v1/responses+: a complete Open Responses response
  # object with Rally's +addressing+ and +usage.cost+.
  class Response < Model
    field :id
    field :object
    field :created_at
    field :completed_at
    field :model
    field :status
    field :output, [Item]
    field :error
    field :incomplete_details
    field :instructions
    field :tools
    field :metadata
    field :addressing, Addressing
    field :usage, Usage

    # The text of every +output_text+ part of the output's messages, joined.
    def output_text
      Array(output).grep(Items::Message).flat_map { |message| parts(message.content) }.join
    end

    private

    def parts(content)
      return [] unless content.is_a?(Array)

      content.filter_map { |part| part["text"] if part.is_a?(Hash) && part["type"] == "output_text" }
    end
  end

  # The answer of +POST /v1/responses/compact+: one +compaction+ item, then
  # the items it kept unchanged.
  class CompactedResponse < Model
    field :id
    field :object
    field :created_at
    field :output, [Item]
    field :usage, Usage
  end
end
