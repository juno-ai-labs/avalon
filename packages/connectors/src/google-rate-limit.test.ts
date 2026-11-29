import { describe, expect, it } from "vitest";
import { asWorkspaceId } from "@rally/contracts";
import {
  authorizedConnection,
  ConnectorError,
  connectorDiagnosticCode,
  createGoogleConnector,
  instrumentConnectorAdapter,
  type ConnectorObserver,
  type ConnectorToolContext,
} from "./index";
import { neverAborts } from "./test-signals";

const workspaceId = asWorkspaceId("11111111-1111-4111-8111-111111111111");
function context(): ConnectorToolContext {
  return { signal: neverAborts(), principal: { type: "workspace", workspaceId },
    connection: authorizedConnection({ id: "connection", workspaceId, scope: "workspace", ownerUserId: null,
      grantedScopes: ["gmail.read", "docs.read", "docs.write"], credentials: { accessToken: "test" }, cursor: {}, config: {} }) };
}
async function call(
  tool: string,
  args: Record<string, unknown>,
  respond: (init: RequestInit | undefined) => Response,
  observer?: ConnectorObserver,
): Promise<ConnectorError> {
  const google = createGoogleConnector({
    clientId: "test", clientSecret: "test", redirectUri: "https://example.test/oauth",
    fetch: async (_input, init) => respond(init),
  });
  const adapter = observer ? instrumentConnectorAdapter(google, observer) : google;
  const error: unknown = await adapter.executeTool(tool, args, context()).then(() => null, (failure: unknown) => failure);
  if (!(error instanceof ConnectorError)) throw new Error(`expected a ConnectorError, got ${String(error)}`);
  return error;
}
const readThread = (respond: () => Response, observer?: ConnectorObserver) =>
  call("gmail.read_thread", { threadId: "thread" }, respond, observer);
const READ_MESSAGE = "Google is limiting requests to this connection. Retry each failed call once, one at a time rather than in parallel. If it fails again, stop and tell the person to try again later.";

describe("Google rate limits", () => {
  it.each([
    ["a 403 rateLimitExceeded", 403, { error: { code: 403, message: "PRIVATE provider text", errors: [{ reason: "rateLimitExceeded", message: "PRIVATE" }] } }],
    ["a 403 userRateLimitExceeded", 403, { error: { code: 403, errors: [{ reason: "userRateLimitExceeded" }] } }],
    ["a 429", 429, { error: { code: 429 } }],
  ])("names %s on a read as a retryable rate limit, without the provider's text", async (_label, status, body) => {
    const error = await readThread(() => Response.json(body, { status, headers: { "retry-after": "3" } }));
    expect(error).toMatchObject({ code: "provider_error", message: READ_MESSAGE });
    expect(error.details).toEqual({ reason: "rate_limited", retryable: true, status, rateLimited: true, retryAfterMs: 3000 });
    expect(connectorDiagnosticCode(error)).toBe(`provider_error:http_${status}:rate_limited`);
    expect(JSON.stringify(error)).not.toContain("PRIVATE");
  });

  it("names a 429 with an HTML body as a rate limit rather than invalid JSON", async () => {
    const error = await readThread(() => new Response("<html>Too Many Requests</html>", { status: 429, headers: { "retry-after": "2" } }));
    expect(error.details).toEqual({ reason: "rate_limited", retryable: true, status: 429, rateLimited: true, retryAfterMs: 2000 });
  });

  it("leaves out a wait Google did not send, or one longer than the failure contract accepts", async () => {
    for (const headers of [{}, { "retry-after": "86401" }]) {
      const error = await readThread(() => Response.json({ error: { code: 429 } }, { status: 429, headers }));
      expect(error.details).toEqual({ reason: "rate_limited", retryable: true, status: 429, rateLimited: true });
    }
  });

  it("does not call a limited write retryable, because an earlier request of the tool may have landed", async () => {
    // docs.create_document with text creates the document, then writes into it.
    const error = await call("docs.create_document", { title: "Notes", text: "Body" }, (init) =>
      String(init?.body ?? "").includes("insertText")
        ? Response.json({ error: { code: 429 } }, { status: 429 })
        : Response.json({ documentId: "created", title: "Notes" }));
    expect(error.message).toBe("Google is limiting requests to this connection. Part of this change may already have been made: check before trying it again, and do not repeat it in parallel. If it fails again, stop and tell the person to try again later.");
    expect(error.details).toEqual({ reason: "rate_limited", status: 429, rateLimited: true });
  });

  it("does not mark a rate-limited Docs read as an access refusal, so it is not retried on another connection", async () => {
    const error = await call("docs.read_document", { documentId: "file" }, () => Response.json(
      { error: { code: 403, errors: [{ reason: "userRateLimitExceeded" }] } }, { status: 403 },
    ));
    expect(error.details).toEqual({ reason: "rate_limited", retryable: true, status: 403, rateLimited: true });
  });

  it("logs the rate limit's diagnostic code beside the operation's code", async () => {
    const observations: Parameters<ConnectorObserver>[] = [];
    await readThread(() => Response.json({ error: { code: 429 } }, { status: 429 }), (...observation) => { observations.push(observation); });
    expect(observations).toContainEqual([
      "warn",
      "connector_operation_finished",
      expect.objectContaining({ operation: "tool_execute", code: "provider_error", diagnostic_code: "provider_error:http_429:rate_limited" }),
    ]);
  });

  it.each(["insufficientPermissions", "quotaExceeded"])("leaves a 403 %s as the generic provider error with Google's body", async (reason) => {
    const body = { error: { code: 403, errors: [{ reason }] } };
    const error = await readThread(() => Response.json(body, { status: 403 }));
    expect(error).toMatchObject({ code: "provider_error", message: "Google API failed (403)" });
    expect(error.details).toEqual(body);
  });
});
