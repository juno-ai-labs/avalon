require "rally"

rally = Rally::Client.new

def read_calendar(participant_id)
  "#{participant_id} is free from 12:00 to 13:30"
end

request = {
  model: "deepseek/deepseek-v4.1-flash-1214",
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" }
  ],
  addressing: { agent_name: "Atlas" },
  tools: [{ type: "function", name: "read_calendar", description: "Reads the asker's calendar for today." }]
}
transcript = [{ role: "user", author: "p_theo", content: "Atlas, am I free at noon?" }]

response = rally.responses.create(**request, input: transcript)
transcript.concat(response.output)

response.output.grep(Rally::Items::FunctionCall).each do |call|
  # Run the call as the person it acts for, never as whoever typed last.
  output = read_calendar(call.on_behalf_of)
  transcript << { type: "function_call_output", call_id: call.call_id, output: output }
end

response = rally.responses.create(**request, input: transcript)
puts response.output_text
