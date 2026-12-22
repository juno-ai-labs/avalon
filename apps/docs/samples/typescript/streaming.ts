import Rally from "@juno-ai-labs/rally";

const rally = new Rally();

const stream = await rally.responses.create({
  model: "deepseek/deepseek-v4.1-flash-1214",
  input: "Write a haiku about Postgres.",
  stream: true,
});

for await (const event of stream) {
  if (event.type === "response.output_text.delta") process.stdout.write(event.delta);
  if (event.type === "response.completed") console.log("\ncost:", event.response.usage?.cost);
}
