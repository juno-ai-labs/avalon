# docs:start create
require "rally"

rally = Rally::Client.new

session = rally.sessions.create(
  agent: {
    model: "deepseek/deepseek-v4.1-flash-1214",
    instructions: "You help a small team plan their week.",
    addressing: { agent_name: "Atlas" }
  },
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" }
  ]
)

puts session.id
# docs:end

# docs:start message
events = rally.sessions.events.create(session.id, events: [
  { type: "session.input.message", author: "p_maya", content: "Atlas, what should we do first?" }
])

events.grep(Rally::SessionEvents::ItemDone).each do |event|
  case event.item
  in { type: "message", role: "assistant", content: [{ text: }, *] } then puts text
  else nil
  end
end
# docs:end
