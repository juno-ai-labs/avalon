import Rally from "@juno-ai-labs/rally";

const rally = new Rally(); // reads RALLY_BASE_URL and RALLY_API_KEY

const response = await rally.responses.create({
  model: "deepseek/deepseek-v4.1-flash-1214",
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" },
  ],
  addressing: { agent_name: "Atlas" },
  input: [{ role: "user", author: "p_maya", content: "Atlas, what is 17 times 23?" }],
});

console.log(response.output_text);
