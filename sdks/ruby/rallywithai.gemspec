# frozen_string_literal: true

require_relative "lib/rally/version"

Gem::Specification.new do |spec|
  spec.name = "rallywithai"
  spec.version = Rally::VERSION
  spec.summary = "The Ruby client for Rally, the multi-person inference and agent API."
  spec.description = "Rally::Client for Rally's stateless responses and stateful sessions, " \
                     "with typed items and events and server-sent event streaming. Standard library only."
  spec.authors = ["Juno AI Labs Inc"]
  spec.licenses = ["MIT"]
  spec.homepage = "https://github.com/juno-ai-labs/avalon/tree/main/sdks/ruby"
  spec.required_ruby_version = ">= 3.3"
  spec.files = Dir["lib/**/*.rb"] + ["LICENSE", "README.md", "rallywithai.gemspec"]
  spec.require_paths = ["lib"]
  spec.metadata["source_code_uri"] = "https://github.com/juno-ai-labs/avalon/tree/main/sdks/ruby"
  spec.metadata["rubygems_mfa_required"] = "true"
end
