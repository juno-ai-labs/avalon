import Rally from "@juno-ai-labs/rally";

const rally = new Rally();

const session = await rally.sessions.create({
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
          authorization: process.env.MAYA_CALENDAR_TOKEN!,
        },
      ],
    },
    { id: "p_theo", name: "Theo" },
  ],
});

await ask("p_maya", "Atlas, what is on my calendar today?"); // runs with Maya's token
await ask("p_theo", "Atlas, what is on Maya's calendar?"); // refused: the tool is Maya's

async function ask(author: string, content: string): Promise<void> {
  const { data } = await rally.sessions.events.create(session.id, {
    events: [{ type: "session.input.message", author, content }],
  });
  for (const event of data) {
    if (event.type !== "session.item.done") continue;
    if (event.item.type === "mcp_call") console.log(`${event.item.name} ran for ${event.item.on_behalf_of}`);
    if (event.item.type === "rally:refused_call") console.log(`Refused: ${event.item.code}`);
  }
}
