import { describe, expect, it } from "vitest";
import { APIStatusError, RallyError, errorFromResponse } from "../../src/error";

describe("decoding an error answer", () => {
  it("carries every field of Rally's error body", () => {
    const error = errorFromResponse(
      400,
      '{"error":{"type":"invalid_request_error","code":"invalid_field","param":"participants[1].id","message":"participants[1].id: appears twice in the roster."}}',
    );

    expect(error).toBeInstanceOf(RallyError);
    expect(error).toBeInstanceOf(APIStatusError);
    expect(error.name).toBe("APIStatusError");
    expect({ status: error.status, type: error.type, code: error.code, param: error.param, message: error.message }).toEqual({
      status: 400,
      type: "invalid_request_error",
      code: "invalid_field",
      param: "participants[1].id",
      message: "participants[1].id: appears twice in the roster.",
    });
  });

  it("reads a null param as null and a missing message as the status", () => {
    const error = errorFromResponse(404, '{"error":{"type":"not_found_error","code":"session_not_found","param":null}}');

    expect({ status: error.status, code: error.code, param: error.param, message: error.message }).toEqual({
      status: 404,
      code: "session_not_found",
      param: null,
      message: "Rally answered 404.",
    });
  });

  it("keeps the status of an answer that is not Rally's, without its body", () => {
    const error = errorFromResponse(502, "<html><body>Bad gateway</body></html>");

    expect({ status: error.status, type: error.type, code: error.code, message: error.message }).toEqual({
      status: 502,
      type: null,
      code: null,
      message: "Rally answered 502 without an error body.",
    });
  });
});
