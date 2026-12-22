import Rally from "@juno-ai-labs/rally";
import type { InputItem } from "@juno-ai-labs/rally";

const rally = new Rally();

const request = {
  model: "deepseek/deepseek-v4.1-flash-1214",
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" },
  ],
  addressing: { agent_name: "Atlas" },
  tools: [{ type: "function" as const, name: "read_calendar", description: "Reads the asker's calendar for today." }],
};
const transcript: InputItem[] = [{ role: "user", author: "p_theo", content: "Atlas, am I free at noon?" }];

let response = await rally.responses.create({ ...request, input: transcript });
transcript.push(...response.output);

for (const item of response.output) {
  if (item.type !== "function_call") continue;
  // Run the call as the person it acts for, never as whoever typed last.
  const output = readCalendar(item.on_behalf_of ?? null);
  transcript.push({ type: "function_call_output", call_id: item.call_id, output });
}

response = await rally.responses.create({ ...request, input: transcript });
console.log(response.output_text);

function readCalendar(participantId: string | null): string {
  return `${participantId} is free from 12:00 to 13:30`;
}
