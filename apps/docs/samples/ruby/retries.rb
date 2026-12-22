require "rally"

rally = Rally::Client.new(
  max_retries: 2,
  retry_delay: { initial: 0.5, max: 8 }, # seconds
  timeout: 30
)

# Every option also works on a single call.
response = rally.responses.create(
  model: "deepseek/deepseek-v4.1-flash-1214",
  input: "Say hello.",
  request_options: { timeout: 120 }
)
puts response.output_text
