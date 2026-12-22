// docs:start create
import Rally from "@juno-ai-labs/rally";

const rally = new Rally();

const session = await rally.sessions.create({
  agent: {
    model: "deepseek/deepseek-v4.1-flash-1214",
    instructions: "You help a small team plan their week.",
    addressing: { agent_name: "Atlas" },
  },
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" },
  ],
});

console.log(session.id);
// docs:end

// docs:start message
const { data } = await rally.sessions.events.create(session.id, {
  events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, what should we do first?" }],
});

for (const event of data) {
  if (event.type === "session.item.done" && event.item.type === "message" && event.item.role === "assistant") {
    console.log(event.item.content);
  }
}
// docs:end
