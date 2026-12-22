require "rally"

rally = Rally::Client.new

stream = rally.responses.stream(
  model: "deepseek/deepseek-v4.1-flash-1214",
  input: "Write a haiku about Postgres."
)

stream.each do |event|
  case event
  when Rally::ResponseEvents::OutputTextDelta then print event.delta
  when Rally::ResponseEvents::Completed then puts "\ncost: #{event.response.usage.cost}"
  end
end
