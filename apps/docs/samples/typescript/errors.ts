import Rally, { APIStatusError } from "@juno-ai-labs/rally";

const rally = new Rally();

try {
  await rally.responses.create({ model: "", input: "Hello" });
} catch (error) {
  if (!(error instanceof APIStatusError)) throw error;
  console.log(error.status, error.code, error.param); // 400 invalid_field model
}
