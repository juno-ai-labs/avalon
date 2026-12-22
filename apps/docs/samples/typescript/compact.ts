import Rally from "@juno-ai-labs/rally";
import type { InputItem } from "@juno-ai-labs/rally";

const rally = new Rally();
const model = "deepseek/deepseek-v4.1-flash-1214";
const participants = [
  { id: "p_maya", name: "Maya" },
  { id: "p_theo", name: "Theo" },
];

let transcript: InputItem[] = [
  { role: "user", author: "p_maya", content: "Atlas, we ship on Friday." },
  { role: "assistant", content: "Noted: the release is on Friday." },
  { role: "user", author: "p_theo", content: "Atlas, what is left to do?" },
];

const compacted = await rally.responses.compact({ model, participants, input: transcript });
transcript = compacted.output; // one compaction item, then the unanswered messages

const response = await rally.responses.create({ model, participants, input: transcript });
console.log(response.output_text);
