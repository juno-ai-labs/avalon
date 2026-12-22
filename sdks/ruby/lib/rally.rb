# frozen_string_literal: true

# The Ruby client for Rally, an open source inference and agent API for
# conversations with two or more people and one agent.
#
#   require "rally"
#
#   rally = Rally::Client.new(base_url: "https://rally.example.com")
#   puts rally.responses.create(model: "openai/gpt-5-mini", input: "Hello").output_text
module Rally
end

require_relative "rally/version"
require_relative "rally/errors"
require_relative "rally/model"
require_relative "rally/items"
require_relative "rally/types"
require_relative "rally/events"
require_relative "rally/sse"
require_relative "rally/stream"
require_relative "rally/request_settings"
require_relative "rally/transport"
require_relative "rally/resources/responses"
require_relative "rally/resources/sessions"
require_relative "rally/client"
