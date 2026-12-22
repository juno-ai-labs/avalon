require "rally"

rally = Rally::Client.new

response = rally.responses.create(
  model: "deepseek/deepseek-v4.1-flash-1214",
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" }
  ],
  addressing: { agent_name: "Atlas" },
  input: [{ role: "user", author: "p_maya", content: "Theo, did the launch email go out?" }]
)

response.output.grep(Rally::Items::NoReply).each do |item|
  puts "No reply: #{item.reason}"
end
