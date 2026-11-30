import { describe, expect, it } from "vitest";
import { z } from "zod";

import { scheduledAlarmErrorCode } from "../src/durable-objects/scheduled-alarm-report";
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
