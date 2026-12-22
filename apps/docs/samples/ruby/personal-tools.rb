require "rally"

rally = Rally::Client.new

session = rally.sessions.create(
  agent: { model: "deepseek/deepseek-v4.1-flash-1214", addressing: { agent_name: "Atlas" } },
  participants: [
    {
      id: "p_maya",
      name: "Maya",
      tools: [
        {
          type: "mcp",
          server_label: "calendar",
          server_url: "https://mcp.example.com/calendar",
          authorization: ENV.fetch("MAYA_CALENDAR_TOKEN")
        }
      ]
    },
    { id: "p_theo", name: "Theo" }
  ]
)

ask = lambda do |author, content|
  events = rally.sessions.events.create(session.id, events: [
    { type: "session.input.message", author: author, content: content }
  ])
  events.grep(Rally::SessionEvents::ItemDone).each do |event|
    case event.item
    when Rally::Items::McpCall then puts "#{event.item.name} ran for #{event.item.on_behalf_of}"
    when Rally::Items::RefusedCall then puts "Refused: #{event.item.code}"
    end
  end
end

ask.call("p_maya", "Atlas, what is on my calendar today?") # runs with Maya's token
ask.call("p_theo", "Atlas, what is on Maya's calendar?") # refused: the tool is Maya's
