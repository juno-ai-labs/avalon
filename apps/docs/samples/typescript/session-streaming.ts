import Rally from "@juno-ai-labs/rally";

const rally = new Rally();
const session = await rally.sessions.create({ agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_theo", name: "Theo" }] });

// docs:start
const stream = await rally.sessions.events.stream(session.id, {
  events: [{ type: "session.input.message", author: "p_theo", content: "Atlas, summarize the plan." }],
});

for await (const event of stream) {
  if (event.type === "session.turn.output_text.delta") process.stdout.write(event.delta);
  if (event.type === "session.turn.completed") console.log("\ncost:", event.usage.cost);
}
// docs:end
