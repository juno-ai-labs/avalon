import type { WorkerLoaderLike } from "../../src/config";

type Entry = { run(call: unknown, names: string[]): Promise<unknown> };

/** What `cloudflare:workers` gives the entry module; the entry only extends it. */
class WorkerEntrypoint {
  constructor(
    readonly ctx: unknown,
    readonly env: unknown,
  ) {}
}

/** One module's source with each of `edits` applied once; a miss means the module changed shape. */
function rewrite(source: string, edits: [string, string][]): string {
  return edits.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`The code-loader stand-in expected \`${from}\` in a Code Mode module. Update test/helpers/code-loader.ts.`);
    return text.replace(from, to);
  }, `"use strict";\n${source}`);
}

/**
 * A stand-in for Cloudflare's Worker Loader, which cannot run on Node. It
 * runs the two modules the runner hands the loader, the real `ENTRY_SOURCE`
 * and the wrapped program, in this process: only their two imports and the
 * entry's `export default` are rewritten so they evaluate as functions. So
 * the entry's own contract (`names`, the probed property names, a tool error
 * thrown with `code = "tool_error"`, the logs) is the code under test.
 *
 * What it does not give is what workerd gives: no isolate, so a program can
 * reach `fetch` and this process's globals, and no RPC, so values are not
 * structured-cloned between host and program. apps/self-host's
 * test/code-mode.test.ts runs the real loader on workerd for those.
 */
export function inProcessLoader(): WorkerLoaderLike {
  return {
    get(_id, factory) {
      const { mainModule, modules } = factory() as { mainModule: string; modules: Record<string, string> };
      const program = new Function(rewrite(modules["program.js"]!, [["export default ", "return "]]))() as unknown;
      const entrySource = rewrite(modules[mainModule]!, [
        ['import { WorkerEntrypoint } from "cloudflare:workers";', ""],
        ['import run from "./program.js";', ""],
        ["export default class", "return class"],
      ]);
      const EntryClass = new Function("WorkerEntrypoint", "run", entrySource)(WorkerEntrypoint, program) as new (ctx: unknown, env: unknown) => Entry;
      return { getEntrypoint: () => new EntryClass({}, {}) };
    },
  };
}
