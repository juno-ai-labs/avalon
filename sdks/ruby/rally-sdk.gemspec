# frozen_string_literal: true

require_relative "lib/rally/version"

Gem::Specification.new do |spec|
  spec.name = "rally-sdk"
  spec.version = Rally::VERSION
  spec.summary = "The Ruby client for Rally, the multi-person inference and agent API."
  spec.description = "Rally::Client for Rally's stateless responses and stateful sessions, " \
                     "with typed items and events and server-sent event streaming. Standard library only."
  spec.authors = ["Juno AI Labs Inc"]
  # AGPL-3.0-only OR LicenseRef-Rally-Commercial, as the repository: either license applies.
  spec.licenses = ["AGPL-3.0-only", "LicenseRef-Rally-Commercial"]
  spec.homepage = "https://github.com/juno-ai-labs/avalon/tree/main/sdks/ruby"
  spec.required_ruby_version = ">= 3.3"
  spec.files = Dir["lib/**/*.rb", "LICENSES/*.txt"] + ["LICENSE", "README.md", "rally-sdk.gemspec"]
  spec.require_paths = ["lib"]
  spec.metadata["source_code_uri"] = "https://github.com/juno-ai-labs/avalon/tree/main/sdks/ruby"
  spec.metadata["rubygems_mfa_required"] = "true"
end
