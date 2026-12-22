/**
 * The module a program's isolate starts from. Plain JavaScript as a string,
 * because it runs inside the loaded Worker, not here.
 *
 * `run(call, names)` is the RPC method the host calls. `call` is a function
 * the host passes over RPC; it is the program's one capability. `tools` is a
 * proxy whose functions forward to it, so an unknown name reaches the host
 * and is refused there by name. `fetch` and `connect` are blocked by the
 * loader (`globalOutbound: null`), not by this module.
 */
export const ENTRY_MODULE = "entry.js";
export const PROGRAM_MODULE = "program.js";

/** Property names a promise or a logger probes; never a tool call. */
const PROBED_NAMES = ["then", "catch", "finally", "toJSON", "constructor", "valueOf", "toString", "inspect"];

export const ENTRY_SOURCE = `
import { WorkerEntrypoint } from "cloudflare:workers";
import run from "./program.js";

const PROBED = new Set(${JSON.stringify(PROBED_NAMES)});

export default class extends WorkerEntrypoint {
  async run(call, names) {
    const logs = [];
    const push = (level, args) => logs.push(level + ": " + args.map((part) => {
      if (typeof part === "string") return part;
      try { return JSON.stringify(part); } catch { return String(part); }
    }).join(" "));
    const programConsole = {
      log: (...args) => push("log", args),
      info: (...args) => push("log", args),
      warn: (...args) => push("warn", args),
      error: (...args) => push("error", args),
    };
    const invoke = (name) => async (input) => {
      const answer = await call(name, JSON.stringify(input === undefined ? {} : input));
      if (!answer.isError) {
        try { return JSON.parse(answer.output); } catch { return answer.output; }
      }
      const error = new Error(answer.output);
      error.code = "tool_error";
      throw error;
    };
    const known = {};
    for (const name of names) known[name] = invoke(name);
    const tools = new Proxy(known, {
      get(target, property) {
        if (typeof property !== "string" || PROBED.has(property)) return Reflect.get(target, property);
        return property in target ? target[property] : invoke(property);
      },
    });
    try {
      const value = await run(tools, programConsole);
      const json = JSON.stringify(value === undefined ? null : value, (_, part) => typeof part === "bigint" ? part.toString() : part);
      return { ok: true, value: json ?? "null", logs };
    } catch (error) {
      return { ok: false, error: error && typeof error.message === "string" ? error.message : String(error), logs };
    }
  }
}
`;

/** The program as a module: the model's function body, always wrapped, with `tools` and `console` in scope. */
export function wrapProgram(code: string): string {
  return `export default async function run(tools, console) {\n${code}\n}`;
}
