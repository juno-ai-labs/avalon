/**
 * One conversation's Terminal lifecycle pass: what its `terminal_lifecycle`
 * alarm entry runs (a warm stop, an archive, or an expiry that takes the final
 * diff first). Every Terminal read and write goes through the conversation's
 * own resident endpoint, so it commits with the row and re-arms the entry in
 * the same transaction. docs/terminal-workspaces.md owns the mechanism.
 */
import { asWorkspaceId } from "@rally/contracts";
import { newId } from "@rally/db";

import type { ScheduledAlarmOutcome } from "../../durable-objects/scheduled-alarms";
import type { Env } from "../../env";
import { logStructuredEvent } from "../../observability/logger";
import { createHarnessRunPortFactory } from "../../runtime/harness-run-port";
import { emitProductUsageTelemetry } from "../../telemetry/product-usage";
import { parseTerminalRegionConfiguration } from "./contract";
import { createTerminalFinalDiffPreserver, reconcileDueTerminalSandbox } from "./lifecycle";
import { createTerminalPortFactory } from "./object-port";
import { createTerminalProviderRpcClient } from "./provider-rpc-client";

/**
 * How long a sandbox the pass could not act on is held before it looks again.
 *
 * A live run's lease, an unsettled command, or another pass's claim keeps the
 * deadline where it is, so re-deriving it gives the same instant; holding is
 * how that is told apart from a stall. The number predates this module: it is
 * the Organization sweep's, carried over unchanged.
 */
const TERMINAL_HELD_SANDBOX_RECHECK_MS = 60_000;

/**
 * How many lifecycle passes in a row may fail before expiry stops insisting on
 * a full final diff.
 *
 * Set 2026-11-30 by the team (ten), not derived here; see
 * docs/adding-security-defensive-and-other-limits.md.
 *
 * Bounds: how long a sandbox whose diff cannot be taken is kept past expiry.
 * Without it: a capture that always fails (a timeout on a huge tree, a broken
 *   repository) keeps the sandbox, and retries, for good.
 * Direction: upper bound on failed passes; the value that restores the
 *   earlier behavior is `Infinity`.
 * Trips: from that pass on, expiry takes only the list of changed files when
 *   the full diff fails, and deletes anyway when that fails too, logging
 *   `terminal_final_diff_summary_only` (warn) or `terminal_final_diff_abandoned`
 *   (error).
 * Derive from: the entry's backoff reaches its thirty-minute ceiling after a
 *   few attempts, so ten failed passes is a few hours of retrying a sandbox
 *   nobody has used for thirty days.
 */
export const TERMINAL_FINAL_DIFF_ATTEMPTS_BEFORE_FALLBACK = 10;

/**
 * How many expiry passes in a row have failed, from the lifecycle entry's own
 * count.
 *
 * The entry counts failures against the instant it is armed at, and that
 * instant moves only when the row's next deadline does. A row left `stopped`
 * behind an archive Daytona never confirms keeps the entry at its old archive
 * deadline, counting archive passes, right through expiry. Those are not
 * failed captures, so they are counted toward
 * `TERMINAL_FINAL_DIFF_ATTEMPTS_BEFORE_FALLBACK` only when the entry is armed
 * at the expiry deadline itself. Otherwise expiry starts from none, and a
 * sandbox whose archive never settled keeps insisting on its full diff.
 */
export function failedExpiryAttempts(
  entry: { dueAt: number; attempt: number },
  expireDueAt: number | null,
): number {
  return expireDueAt !== null && entry.dueAt === expireDueAt ? entry.attempt : 0;
}

export interface ConversationTerminalLifecycleInput {
  /** Logs and telemetry. */
  env: Env;
  /**
   * The conversation's execution environment: its resident Terminal and run
   * authorities installed, and `DB` routed to the Organization for the final
   * diff's resource row.
   */
  executionEnv: Env;
  workspaceId: string;
  workstreamId: string;
  substreamId: string;
  now: Date;
  /** How many expiry passes have failed in a row; see {@link failedExpiryAttempts}. */
  failedAttempts: number;
}

/** Advance this conversation's sandbox to whatever state is now due. */
export async function advanceConversationTerminalSandbox(
  input: ConversationTerminalLifecycleInput,
): Promise<ScheduledAlarmOutcome> {
  const { env, executionEnv, workspaceId, workstreamId, substreamId, now, failedAttempts } = input;
  const configuration = parseTerminalRegionConfiguration(env);
  if (configuration.capability !== "supported") throw new Error("terminal_provider_unavailable");
  // Disposed when the pass ends: the object never ends the context that would
  // release the provider session for it.
  const provider = createTerminalProviderRpcClient(env.TERMINAL_PROVIDER, configuration);
  try {
    const port = createTerminalPortFactory(executionEnv, undefined, substreamId);
    const result = await reconcileDueTerminalSandbox(
      createHarnessRunPortFactory(executionEnv),
      port,
      provider,
      workspaceId,
      workstreamId,
      now,
      createTerminalFinalDiffPreserver(executionEnv, provider, workspaceId, workstreamId, substreamId, {
        lastResort: failedAttempts >= TERMINAL_FINAL_DIFF_ATTEMPTS_BEFORE_FALLBACK,
      }),
      undefined,
      substreamId,
    );
    const fields = { workspace_id: workspaceId, workstream_id: workstreamId, substream_id: substreamId };
    if (result.lostSandbox) {
      // A deleted workspace is a loss someone should see, not a routine transition.
      logStructuredEvent(env, "warn", "terminal_sandbox_retired_after_loss", { ...fields, transition: result.transition });
    }
    if (result.transition === "deferred") return { waitMs: TERMINAL_HELD_SANDBOX_RECHECK_MS };
    if (result.transition === "none") return;
    logStructuredEvent(env, "info", "terminal_sandbox_lifecycle_transition", { ...fields, transition: result.transition });
    if (result.transition === "expired") {
      const repository = await port(workspaceId, workstreamId).selectedRepository();
      emitProductUsageTelemetry(env, {
        workspaceId: asWorkspaceId(workspaceId),
        name: "terminal_workspace_terminal",
        properties: {
          workstreamId,
          action: "expire",
          result: "success",
          duration: "unknown",
          repositorySelected: repository !== null,
          connectorType: repository ? "github" : "none",
          localFilesRetained: false,
        },
        operationId: workstreamId,
        eventId: newId(),
      });
    }
    // The settled transition moved the row, and with it the next deadline;
    // the alarm re-derives the entry from the row.
    return;
  } finally {
    provider[Symbol.dispose]();
  }
}
