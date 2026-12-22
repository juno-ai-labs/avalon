import Rally from "@juno-ai-labs/rally";

const rally = new Rally();

const response = await rally.responses.create({
  model: "deepseek/deepseek-v4.1-flash-1214",
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" },
  ],
  addressing: { agent_name: "Atlas" },
  input: [{ role: "user", author: "p_maya", content: "Theo, did the launch email go out?" }],
});

for (const item of response.output) {
  if (item.type === "rally:no_reply") console.log("No reply:", item.reason);
}
