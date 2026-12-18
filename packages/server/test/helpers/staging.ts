import type { SessionStore } from "../../src/store/types";

/**
 * Tools for staging an interleaving by cause, never by time (docs/testing.md):
 * a test holds one side at a known point, makes the other write, then lets
 * the first go on.
 */

/** A promise the test resolves when it chooses, such as a FakeUpstream step's `hold`. */
export function latch(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** Polls until a condition the test caused holds, with a budget well under the test's. */
export async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * The store with one method paused: each call `when` picks waits until the
 * test opens the pause, before the real call or, with `after`, once the real
 * call returned. Calls made after `open` pass straight through.
 */
export function pauseStore<K extends keyof SessionStore>(
  inner: SessionStore,
  method: K,
  options: { when?: (...args: Parameters<SessionStore[K]>) => boolean; after?: boolean } = {},
): { store: SessionStore; arrived: () => number; open: () => void } {
  const gate = latch();
  let opened = false;
  let arrived = 0;
  const real = inner[method] as (...args: unknown[]) => Promise<unknown>;
  const paused = async (...args: unknown[]) => {
    const pauses = !opened && (options.when?.(...(args as Parameters<SessionStore[K]>)) ?? true);
    if (pauses && !options.after) {
      arrived += 1;
      await gate.promise;
    }
    const result = await real(...args);
    if (pauses && options.after) {
      arrived += 1;
      await gate.promise;
    }
    return result;
  };
  return {
    store: Object.create(inner, { [method]: { value: paused } }) as SessionStore,
    arrived: () => arrived,
    open: () => {
      opened = true;
      gate.open();
    },
  };
}
