import { describe, expect, it } from "vitest";

import { scheduledAlarmLogError } from "../src/durable-objects/scheduled-alarm-report";
import { diagnosticErrorFields } from "../src/observability/logger";
import { TerminalProviderError } from "../src/services/terminal/provider-contract";

describe("a failure's log-row fields", () => {
  it("keeps a provider's sentence out of the code, and beside it", () => {
    const error = new TerminalProviderError(
      "Sandbox 498f5a44-14ef-4629-b1d4-dbd078e25433 failed to start with status: error, error reason: null",
      "DaytonaError",
    );
    expect(scheduledAlarmLogError(error)).toEqual({
      code: "handler_error:DaytonaError",
      error_message: "Sandbox 498f5a44-14ef-4629-b1d4-dbd078e25433 failed to start with status: error, error reason: null",
    });
  });

  it("logs a code-shaped message as the code, value and all", () => {
    expect(scheduledAlarmLogError(new Error("terminal_final_diff_failed:exit_128")))
      .toEqual({ code: "terminal_final_diff_failed:exit_128" });
  });

  it("names the class of a failure that carried no code and no message", () => {
    expect(diagnosticErrorFields(new Error(""), "terminal_lifecycle_handoff_failed"))
      .toEqual({ code: "terminal_lifecycle_handoff_failed:Error" });
  });

  it("names a runtime failure the platform recognizes, and keeps its sentence", () => {
    expect(diagnosticErrorFields(new Error("Network connection lost."), "terminal_lifecycle_handoff_failed"))
      .toEqual({ code: "terminal_lifecycle_handoff_failed:network_connection_lost", error_message: "Network connection lost." });
  });

  it("falls back to the bare code for something thrown that is not an error", () => {
    expect(scheduledAlarmLogError("not an error")).toEqual({ code: "handler_error" });
  });
});
