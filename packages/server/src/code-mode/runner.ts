import type { WorkerLoaderLike } from "../config";
import { sha256Hex } from "../hash";
import type { CodeOutcome, CodeRunner } from "../sessions/turn";
import type { PendingCallRecord, ReceiptRecord } from "../store/types";
import { refusalOutput } from "../tools";
import { ENTRY_MODULE, ENTRY_SOURCE, PROGRAM_MODULE, wrapProgram } from "./entry";

/**
 * How long the gateway waits, once every call in flight has settled and only
 * function calls are left, for the program to start another call before it
 * ends the run and hands the waiting calls out. Calls a program starts
 * together, as in `Promise.all`, reach the host within a few milliseconds of
 * each other; this only has to cover that. 25 ms is a founder decision.
 */
const QUIET_MS = 25;

/**
 * Calls a program cannot repeat: a re-run matches each call to its first run
 * by position and input, so a call whose input came from the clock or a
 * random number would not match and would run again (design, "A program that
 * calls function tools").
 */
const UNREPEATABLE = /\b(?:Date\.now|new\s+Date|Math\.random|crypto\.getRandomValues|crypto\.randomUUID|performance\.now)\b/u;

interface Answer {
  output: string;
  isError: boolean;
}

/**
 * Code Mode over Cloudflare's Worker Loader. Each run loads the program in an
 * isolate with no network; its one capability is the `call` function, which
 * makes the turn's tool calls through the host's gateway.
 */
export function createCodeRunner(loader: WorkerLoaderLike): CodeRunner {
  return {
    async run(input): Promise<CodeOutcome> {
      if (/\btools\b/u.test(input.code) && UNREPEATABLE.test(input.code)) {
        return {
          status: "returned",
          isError: true,
          output: refusalOutput(
            "program_not_repeatable",
            "This program calls tools and reads the clock or a random number. A program may run again after its function results arrive, so it must make the same calls each time. Remove the clock or random value and run it again.",
          ),
        };
      }

      // A child call's id is `${callId}_${position}_${hash}` and a hash has no
      // underscore, so each earlier record is found by its id up to the last
      // underscore: one lookup per call, the first record for a position kept.
      type Earlier = { id: string; receipt: ReceiptRecord | null; pending: PendingCallRecord | null };
      const earlierByPrefix = new Map<string, Earlier>();
      for (const record of [
        ...input.receipts.map((receipt): Earlier => ({ id: receipt.key, receipt, pending: null })),
        ...input.pendingCalls.map((pending): Earlier => ({ id: pending.callId, receipt: null, pending })),
      ]) {
        const prefix = record.id.slice(0, record.id.lastIndexOf("_") + 1);
        if (!earlierByPrefix.has(prefix)) earlierByPrefix.set(prefix, record);
      }

      const waiting: { callId: string; name: string; arguments: string }[] = [];
      let inFlight = 0;
      let position = 0;
      let mismatch: string | null = null;
      let wake: (() => void) | null = null;
      const touch = () => wake?.();

      const call = async (name: string, args: string): Promise<Answer> => {
        const index = position++;
        const hash = (await sha256Hex(`${name}\u0000${args}`)).slice(0, 12);
        const prefix = `${input.callId}_${index}_`;
        const childCallId = `${prefix}${hash}`;
        const earlier = earlierByPrefix.get(prefix);
        if (earlier && earlier.id !== childCallId) {
          mismatch = `Call ${index + 1} (\`${name}\`) differs from the same call when this program first ran. A program must make the same calls, in the same order, each time it runs.`;
          touch();
          return new Promise<Answer>(() => undefined);
        }
        if (earlier?.receipt && earlier.receipt.status !== "started") {
          const recorded = earlier.receipt.result as Answer | null;
          return recorded ?? { output: refusalOutput("mcp_call_outcome_unknown", `The outcome of \`${name}\` is unknown.`), isError: true };
        }
        if (earlier?.pending && earlier.pending.status !== "waiting") {
          const output = earlier.pending.output;
          return {
            output: typeof output === "string" ? output : JSON.stringify(output),
            isError: earlier.pending.isError || earlier.pending.status !== "answered",
          };
        }
        inFlight += 1;
        try {
          const answer = await input.gateway.call(name, args, childCallId);
          if (answer.pending) {
            waiting.push({ callId: childCallId, name, arguments: args });
            return new Promise<Answer>(() => undefined);
          }
          return { output: answer.output, isError: answer.isError };
        } finally {
          inFlight -= 1;
          touch();
        }
      };

      const entrypoint = loader
        .get(`rally-code-${input.callId}-${crypto.randomUUID()}`, () => ({
          compatibilityDate: "2026-08-01",
          mainModule: ENTRY_MODULE,
          modules: { [ENTRY_MODULE]: ENTRY_SOURCE, [PROGRAM_MODULE]: wrapProgram(input.code) },
          globalOutbound: null,
        }))
        .getEntrypoint() as { run(call: unknown, names: string[]): Promise<{ ok: boolean; value?: string; error?: string; logs: string[] }> };

      const finished = entrypoint.run(call, input.tools.map((tool) => tool.name)).then((result) => ({ kind: "finished" as const, result }));
      const stalled = new Promise<{ kind: "stalled" }>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        wake = () => {
          if (timer) clearTimeout(timer);
          timer = null;
          if (mismatch !== null) {
            resolve({ kind: "stalled" });
            return;
          }
          if (waiting.length > 0 && inFlight === 0) {
            timer = setTimeout(() => {
              if (waiting.length > 0 && inFlight === 0) resolve({ kind: "stalled" });
            }, QUIET_MS);
          }
        };
      });
      const aborted = new Promise<never>((_, reject) => {
        if (input.signal.aborted) reject(input.signal.reason);
        input.signal.addEventListener("abort", () => reject(input.signal.reason), { once: true });
      });
      const outcome = await Promise.race([finished, stalled, aborted]);
      if (mismatch !== null) {
        return { status: "returned", isError: true, output: refusalOutput("program_changed", mismatch) };
      }
      if (outcome.kind === "stalled") return { status: "waiting", calls: waiting };
      const { result } = outcome;
      const logs = result.logs.length > 0 ? `\n\nconsole:\n${result.logs.join("\n")}` : "";
      if (result.ok) return { status: "returned", isError: false, output: `${result.value ?? "null"}${logs}` };
      return { status: "returned", isError: true, output: `${refusalOutput("program_failed", result.error ?? "The program failed.")}${logs}` };
    },
  };
}
