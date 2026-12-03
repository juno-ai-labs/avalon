import * as React from 'react';
import { ARTIFACT_ACCESS_PATH, ARTIFACT_ACCESS_WINDOW_MESSAGE } from '@rally/contracts';

/**
 * Where Safari's one-time access window opens for a frame showing `frameSrc`:
 * `/__rally/access` at that address's origin, or null for an address that is
 * not an http(s) URL.
 */
export function artifactAccessWindowUrl(frameSrc: string): string | null {
  try {
    const url = new URL(frameSrc);
    return url.protocol === 'https:' || url.protocol === 'http:' ? `${url.origin}${ARTIFACT_ACCESS_PATH}` : null;
  } catch { return null; }
}

/**
 * The app's half of Safari's storage access step for a framed artifact.
 *
 * The frame's redeem page posts `ARTIFACT_ACCESS_WINDOW_MESSAGE` from a click
 * on its second step, after Safari refused it storage access. The app, not the
 * frame, opens the window: the frame has no popup tokens, because a popup that
 * escaped its sandbox would keep `opener`. Only the frame's own window is
 * heard, and only the message's type is read; the URL comes from the address
 * the app set, so a site cannot choose where the window goes. `noopener`
 * keeps the window from reaching back into the app.
 *
 * The frame's open code lives 60 seconds, which a person can spend in that
 * window, so when the app has focus again it calls `onReturn` to load the
 * frame from a fresh address. See `docs/canvas-artifact-access.md`.
 */
export function useArtifactAccessWindow(
  frameRef: React.RefObject<HTMLIFrameElement | null>,
  frameSrc: string | null,
  onReturn: () => void,
): void {
  const returned = React.useRef(onReturn);
  React.useEffect(() => { returned.current = onReturn; }, [onReturn]);
  React.useEffect(() => {
    const target = frameSrc ? artifactAccessWindowUrl(frameSrc) : null;
    if (!target) return undefined;
    const origin = new URL(target).origin;
    const back = (): void => returned.current();
    const receive = (event: MessageEvent): void => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== origin) return;
      const data: unknown = event.data;
      if (typeof data !== 'object' || data === null || Reflect.get(data, 'type') !== ARTIFACT_ACCESS_WINDOW_MESSAGE) return;
      window.open(target, '_blank', 'noopener');
      window.removeEventListener('focus', back);
      window.addEventListener('focus', back, { once: true });
    };
    window.addEventListener('message', receive);
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('focus', back);
    };
  }, [frameRef, frameSrc]);
}
