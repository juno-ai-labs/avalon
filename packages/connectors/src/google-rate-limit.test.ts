import { describe, expect, it } from "vitest";
import { asWorkspaceId } from "@rally/contracts";
import { authorizedConnection, connectorDiagnosticCode, createGoogleConnector, type ConnectorToolContext } from "./index";

const workspaceId = asWorkspaceId("11111111-1111-4111-8111-111111111111");
function context(): ConnectorToolContext {
  return { signal: new AbortController().signal, principal: { type: "workspace", workspaceId },
    connection: authorizedConnection({ id: "connection", workspaceId, scope: "workspace", ownerUserId: null,
      grantedScopes: ["gmail.read"], credentials: { accessToken: "test" }, cursor: {}, config: {} }) };
}
function readThread(response: () => Response) {
  return createGoogleConnector({ clientId: "test", clientSecret: "test", redirectUri: "https://example.test/oauth", fetch: async () => response() })
    .executeTool("gmail.read_thread", { threadId: "thread" }, context())
    .catch((error: unknown) => error);
}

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
    const error = await readThread(() => Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, { status: 429 }));
    expect(error).toMatchObject({ details: { reason: "rate_limited", rateLimited: true } });
  });

  it("leaves a 403 permission refusal and a daily quota as the generic provider error", async () => {
    for (const reason of ["insufficientPermissions", "quotaExceeded"]) {
      const error = await readThread(() => Response.json({ error: { code: 403, errors: [{ reason }] } }, { status: 403 }));
      expect(error).toMatchObject({ code: "provider_error" });
      expect((error as { details?: { reason?: unknown } }).details?.reason).not.toBe("rate_limited");
    }
  });
});
