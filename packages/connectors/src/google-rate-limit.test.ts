import { describe, expect, it } from "vitest";
import { asWorkspaceId } from "@rally/contracts";
import { authorizedConnection, connectorDiagnosticCode, createGoogleConnector, type ConnectorToolContext } from "./index";

const workspaceId = asWorkspaceId("11111111-1111-4111-8111-111111111111");
function context(): ConnectorToolContext {
  return { signal: new AbortController().signal, principal: { type: "workspace", workspaceId },
    connection: authorizedConnection({ id: "connection", workspaceId, scope: "workspace", ownerUserId: null,
      grantedScopes: ["gmail.read", "docs.read"], credentials: { accessToken: "test" }, cursor: {}, config: {} }) };
}
function call(tool: string, args: Record<string, unknown>, response: () => Response) {
  return createGoogleConnector({ clientId: "test", clientSecret: "test", redirectUri: "https://example.test/oauth", fetch: async () => response() })
    .executeTool(tool, args, context())
    .catch((error: unknown) => error);
}
const readThread = (response: () => Response) => call("gmail.read_thread", { threadId: "thread" }, response);

describe("Google rate limits", () => {
  it("names a 403 rateLimitExceeded as a retryable rate limit with Google's wait, without the provider's text", async () => {
    const error = await readThread(() => Response.json(
      { error: { code: 403, message: "PRIVATE provider text", errors: [{ reason: "rateLimitExceeded", message: "PRIVATE" }] } },
      { status: 403, headers: { "retry-after": "3" } },
    ));
    expect(error).toMatchObject({
      code: "provider_error",
      details: { reason: "rate_limited", retryable: true, retryAfterMs: 3000 },
      message: expect.stringContaining("one at a time"),
    });
    expect(connectorDiagnosticCode(error as never)).toBe("provider_error:http_403:rate_limited");
    expect(JSON.stringify(error)).not.toContain("PRIVATE");
  });

  it("names a 429 as a rate limit", async () => {
    const error = await readThread(() => Response.json({ error: { code: 429 } }, { status: 429 }));
    expect(error).toMatchObject({ details: { reason: "rate_limited", rateLimited: true, status: 429 } });
  });

  it("names a 429 with an HTML body as a rate limit rather than invalid JSON", async () => {
    const error = await readThread(() => new Response("<html>Too Many Requests</html>", { status: 429, headers: { "retry-after": "2" } }));
    expect(error).toMatchObject({ details: { reason: "rate_limited", retryAfterMs: 2000 } });
  });

  it("does not mark a rate-limited Docs read as an access refusal, so it is not retried on another connection", async () => {
    const error = await call("docs.read_document", { documentId: "file" }, () => Response.json(
      { error: { code: 403, errors: [{ reason: "userRateLimitExceeded" }] } }, { status: 403 },
    ));
    expect(error).toMatchObject({ code: "provider_error", details: { reason: "rate_limited" } });
    expect((error as { details: Record<string, unknown> }).details).not.toHaveProperty("resourceAccessRefused");
  });

  it("leaves a 403 permission refusal and a daily quota as the generic provider error with Google's body", async () => {
    for (const reason of ["insufficientPermissions", "quotaExceeded"]) {
      const body = { error: { code: 403, errors: [{ reason }] } };
      const error = await readThread(() => Response.json(body, { status: 403 }));
      expect(error).toMatchObject({ code: "provider_error", message: "Google API failed (403)" });
      expect((error as { details: unknown }).details).toEqual(body);
    }
  });
});
