import Rally, { RallyError } from "@juno-ai-labs/rally";

const rally = new Rally();

try {
  await rally.responses.create({ model: "", input: "Hello" });
} catch (error) {
  if (!(error instanceof RallyError)) throw error;
  console.log(error.status, error.code, error.param); // 400 invalid_field model
}
