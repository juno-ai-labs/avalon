import { describe, expect, it } from "vitest";
import { buildOpenApi } from "./openapi";

describe("buildOpenApi", () => {
  const document = buildOpenApi("9.9.9") as {
    info: { version: string };
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
  };

  it("describes every route the server serves", () => {
    expect(Object.keys(document.paths)).toEqual([
      "/v1/responses",
      "/v1/responses/compact",
      "/v1/sessions",
      "/v1/sessions/{session_id}",
      "/v1/sessions/{session_id}/participants/{participant_id}",
      "/v1/sessions/{session_id}/events",
    ]);
    expect(document.info.version).toBe("9.9.9");
  });

  it("carries Rally's fields on the Responses request, from the schema the server parses with", () => {
    const properties = Object.keys(document.components.schemas.ResponsesRequest?.properties ?? {});
    expect(properties).toEqual(expect.arrayContaining(["model", "input", "participants", "addressing"]));
  });
});
