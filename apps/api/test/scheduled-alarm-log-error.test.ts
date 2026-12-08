import { describe, expect, it } from "vitest";
import { z } from "zod";

import { failureDetail, scheduledAlarmErrorCode } from "../src/durable-objects/scheduled-alarm-report";
import { TerminalProviderError } from "../src/services/terminal/provider-contract";

describe("a gated alarm failure's code", () => {
  it("names a provider failure by the provider's own code, never its sentence", () => {
    expect(scheduledAlarmErrorCode(new TerminalProviderError(
      "Sandbox 498f5a44-14ef-4629-b1d4-dbd078e25433 failed to start with status: error, error reason: null",
      "DaytonaError",
    ))).toBe("handler_error:DaytonaError");
  });

  it("prefers the provider's code over a message that happens to look like one", () => {
    expect(scheduledAlarmErrorCode(new TerminalProviderError("timeout", "DaytonaTimeoutError:504")))
      .toBe("handler_error:DaytonaTimeoutError:504");
  });

  it("keeps a code-shaped message, value and all", () => {
    expect(scheduledAlarmErrorCode(new Error("terminal_final_diff_failed:exit_128")))
      .toBe("terminal_final_diff_failed:exit_128");
    expect(scheduledAlarmErrorCode(new Error("x_failed\n"))).toBe("x_failed");
  });

  it("names a runtime failure the platform recognizes", () => {
    expect(scheduledAlarmErrorCode(new Error("Network connection lost."))).toBe("handler_error:network_connection_lost");
  });

  it("names a schema rejection by its paths and issue codes", () => {
    const rejection = z.strictObject({ kind: z.literal("a") }).safeParse({ kind: "b" });
    if (rejection.success) throw new Error("expected a rejection");
    expect(scheduledAlarmErrorCode(rejection.error)).toMatch(/^handler_error:ZodError:kind:/u);
  });

  it("falls back to the error's class, and to the bare code for a non-error", () => {
    expect(scheduledAlarmErrorCode(new SyntaxError("Unexpected token < in JSON"))).toBe("handler_error:SyntaxError");
    expect(scheduledAlarmErrorCode("not an error")).toBe("handler_error");
  });
});

describe("a gated alarm failure's detail", () => {
  it("follows the message with its cause's text", () => {
    expect(failureDetail(new Error("x_failed", { cause: new Error("timed out") }))).toBe("x_failed: timed out");
  });

  it("does not repeat a cause the message already quotes", () => {
    expect(failureDetail(new Error("timed out", { cause: new Error("timed out") }))).toBe("timed out");
    expect(failureDetail(new Error("workspace_runtime_statement_failed: no such table: t :: SELECT 1", {
      cause: new Error("no such table: t"),
    }))).toBe("workspace_runtime_statement_failed: no such table: t :: SELECT 1");
  });

  it("is the cause alone under an empty message, and ignores a cause that is not an error", () => {
    expect(failureDetail(new Error("", { cause: new Error("timed out") }))).toBe("timed out");
    expect(failureDetail(new Error("x_failed", { cause: "timed out" }))).toBe("x_failed");
    expect(failureDetail("not an error")).toBe("");
  });
});
