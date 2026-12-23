import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { RallyError } from "../../src/index";
import { testClient } from "./client";

const MODEL = "test/model";

async function failure(promise: Promise<unknown>): Promise<RallyError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof RallyError)) throw new Error(`Expected a RallyError, got ${inspect(error)}`);
  return error;
}

describe("errors", () => {
  it("11a. raises RallyError with status 401 for a wrong key, without the key in it", async () => {
    const wrongKey = "rk_wrong_key_for_test";
    const error = await failure(testClient(wrongKey).responses.create({ model: MODEL, input: "hello" }));

    expect(error).toMatchObject({ name: "APIStatusError", status: 401, type: "authentication_error", code: "invalid_api_key", param: null });
    expect(`${error.message} ${inspect(error)} ${JSON.stringify(error)}`).not.toContain(wrongKey);
  });

  it("11b. raises RallyError with param naming the invalid field", async () => {
    const error = await failure(testClient().responses.create({ model: "", input: "hello" }));

    expect(error).toMatchObject({ status: 400, type: "invalid_request_error", code: "invalid_field", param: "model" });
  });

  it("11c. raises a refused stream before the first event", async () => {
    const error = await failure(testClient().responses.create({ model: MODEL, input: "hello", stream: true, store: true }));

    expect(error).toMatchObject({ status: 400, code: "stateless_only", param: "store" });
  });

  it("11d. names a session event's rejected field and keeps an MCP token out of the error", async () => {
    const rally = testClient();
    const rejected = await failure(
      rally.sessions.create({
        agent: { model: MODEL },
        participants: [{ id: "p_ann", name: "Ann", tools: [{ type: "mcp", server_label: "not a label", server_url: "http://127.0.0.1:1/mcp", authorization: "tok_secret_test" }] }],
      }),
    );
    expect(rejected).toMatchObject({ status: 400, code: "invalid_field", param: "participants[0].tools[0].server_label" });
    expect(`${rejected.message} ${inspect(rejected)}`).not.toContain("tok_secret_test");

    const session = await rally.sessions.create({ agent: { model: MODEL }, participants: [{ id: "p_ann", name: "Ann" }] });
    const unknownAuthor = await failure(
      rally.sessions.events.stream(session.id, { events: [{ type: "session.input.message", author: "p_nobody", content: "hi" }] }),
    );
    expect(unknownAuthor).toMatchObject({ status: 400, code: "unknown_participant", param: "events[0].author" });
  });

  it("11e. wraps a refused connection in RallyError with no status", async () => {
    const { Rally } = await import("../../src/index");
    const rally = new Rally({ baseURL: "http://127.0.0.1:1", apiKey: "rk_unreachable_test" });
    const error = await failure(rally.sessions.retrieve("sess_none"));

    expect(error.status).toBeNull();
    expect(error.name).toBe("APIConnectionError");
    expect(error.message).toBe("The connection to Rally failed.");
    expect(error.cause).toBeInstanceOf(TypeError);
  });
});
