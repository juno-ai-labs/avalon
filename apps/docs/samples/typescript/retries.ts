import Rally from "@juno-ai-labs/rally";

const rally = new Rally({
  maxRetries: 2,
  retryDelay: { initial: 500, max: 8_000 }, // milliseconds
  timeout: 30_000,
});

// Every option also works on a single call.
const response = await rally.responses.create(
  { model: "deepseek/deepseek-v4.1-flash-1214", input: "Say hello." },
  { timeout: 120_000 },
);
console.log(response.output_text);
