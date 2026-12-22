require "rally"

rally = Rally::Client.new
session = rally.sessions.create(agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_theo", name: "Theo" }])

# docs:start
stream = rally.sessions.events.stream(session.id, events: [
  { type: "session.input.message", author: "p_theo", content: "Atlas, summarize the plan." }
])

stream.each do |event|
  case event
  when Rally::SessionEvents::OutputTextDelta then print event.delta
  when Rally::SessionEvents::TurnCompleted then puts "\ncost: #{event.usage.cost}"
  end
end
# docs:end
