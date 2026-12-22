require "rally"

rally = Rally::Client.new

session = rally.sessions.create(
  agent: {
    model: "deepseek/deepseek-v4.1-flash-1214",
    addressing: { agent_name: "Atlas" },
    tools: [{ type: "function", name: "create_ticket", description: "Files a ticket." }]
  },
  participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }]
)

items = nil
pending = [{ type: "session.input.message", author: "p_maya", content: "Atlas, file a ticket for the demo." }]

until pending.empty?
  # Posting the last result resumes the turn, which may ask for more calls.
  events = rally.sessions.events.create(session.id, events: pending)
  items = events.grep(Rally::SessionEvents::ItemDone).map(&:item)
  pending = items.grep(Rally::Items::FunctionCall).map do |call|
    puts "Running #{call.name} for #{call.on_behalf_of}"
    { type: "session.input.tool_result", call_id: call.call_id, output: "Filed as TICKET-42" }
  end
end

puts items.last.to_h
