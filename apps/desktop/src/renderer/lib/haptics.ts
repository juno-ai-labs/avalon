/**
 * A tap felt in the hand, where the host has one. Shared screens name what
 * happened; the host decides how it feels. The desktop and a plain browser
 * install nothing, so a call is free there. The mobile app's bridge installs a
 * sink that asks the native shell to play it (`docs/mobile-canvas-client.md`).
 *
 * The kinds follow iOS's feedback generators: `light` and `medium` for a
 * control taking effect, `success` and `error` for an outcome.
 */
export type HapticKind = 'light' | 'medium' | 'success' | 'error';

let sink: ((kind: HapticKind) => void) | undefined;

export function installHapticSink(next: (kind: HapticKind) => void): void { sink = next; }

export function haptic(kind: HapticKind): void { sink?.(kind); }
