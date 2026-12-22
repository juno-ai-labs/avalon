import Rally from "@juno-ai-labs/rally";

const rally = new Rally();

const session = await rally.sessions.create({
  agent: {
    model: "deepseek/deepseek-v4.1-flash-1214",
    addressing: { agent_name: "Atlas" },
    tools: [{ type: "function", name: "create_ticket", description: "Files a ticket." }],
  },
  participants: [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }],
});

let { data } = await rally.sessions.events.create(session.id, {
  events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, file a ticket for the demo." }],
});

for (;;) {
  const results = data.flatMap((event) => {
    if (event.type !== "session.item.done" || event.item.type !== "function_call") return [];
    const { call_id, name, on_behalf_of } = event.item;
    console.log(`Running ${name} for ${on_behalf_of}`);
    return [{ type: "session.input.tool_result" as const, call_id, output: "Filed as TICKET-42" }];
  });
  if (results.length === 0) break;
  // Posting the last result resumes the turn, which may ask for more calls.
  ({ data } = await rally.sessions.events.create(session.id, { events: results }));
}

const reply = data.findLast((event) => event.type === "session.item.done" && event.item.type === "message");
console.log(JSON.stringify(reply));
