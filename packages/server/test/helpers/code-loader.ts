import type { WorkerLoaderLike } from "../../src/config";

type Answer = { output: string; isError: boolean };
type Call = (name: string, args: string) => Promise<Answer>;

const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<unknown>;

/**
 * A stand-in for Cloudflare's Worker Loader, which cannot run on Node. It runs
 * the program in this process with the same `run(call, names)` contract as
 * `ENTRY_SOURCE`: `tools.<name>(args)` calls the host's `call`, a result is
 * parsed as JSON, and an error answer throws. Everything around it (the
 * runner, the turn, the store) is the real code; apps/self-host's test runs
 * the real isolate on workerd.
 */
export function inProcessLoader(): WorkerLoaderLike {
  return {
    get(_id, factory) {
      const { modules } = factory() as { modules: Record<string, string> };
      const source = modules["program.js"]!;
      const body = source.slice(source.indexOf("{\n") + 2, source.lastIndexOf("\n}"));
      const program = new AsyncFunction("tools", body);
      return {
        getEntrypoint: () => ({
          async run(call: Call) {
            const tools = new Proxy({}, {
              get: (_target, name) => async (input: unknown) => {
                const answer = await call(String(name), JSON.stringify(input ?? {}));
                if (answer.isError) throw new Error(answer.output);
                try {
                  return JSON.parse(answer.output) as unknown;
                } catch {
                  return answer.output;
                }
              },
            });
            try {
              return { ok: true, value: JSON.stringify((await program(tools)) ?? null), logs: [] };
            } catch (error) {
              return { ok: false, error: (error as Error).message, logs: [] };
            }
          },
        }),
      };
    },
  };
}
