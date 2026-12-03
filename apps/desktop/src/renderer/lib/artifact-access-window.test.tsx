import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useArtifactAccessWindow } from './artifact-access-window';

const SITE = 'https://abc-g.rallyusercontent.test';

function framed() {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  return { frame, ref: { current: frame } };
}

function post(source: Window | null, origin: string, data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { source, origin, data }));
}

describe('useArtifactAccessWindow', () => {
  afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

  it('opens the fixed access page at the frame address origin, without an opener', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { frame, ref } = framed();
    renderHook(() => useArtifactAccessWindow(ref, `${SITE}/__rally/open?return=/x#code`, () => undefined));

    post(frame.contentWindow, SITE, { type: 'rally-artifact-access-window', url: 'https://evil.test/' });

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('https://abc-g.rallyusercontent.test/__rally/access', '_blank', 'noopener');
  });

  it('loads the frame again once when the app has focus after the window opened', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { frame, ref } = framed();
    const reload = vi.fn();
    renderHook(() => useArtifactAccessWindow(ref, `${SITE}/__rally/open#code`, reload));

    window.dispatchEvent(new Event('focus'));
    expect(reload).not.toHaveBeenCalled();
    post(frame.contentWindow, SITE, { type: 'rally-artifact-access-window' });
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores another window, another origin and another message type', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { frame, ref } = framed();
    const other = framed().frame;
    renderHook(() => useArtifactAccessWindow(ref, `${SITE}/__rally/open`, () => undefined));

    post(other.contentWindow, SITE, { type: 'rally-artifact-access-window' });
    post(frame.contentWindow, 'https://other-g.rallyusercontent.test', { type: 'rally-artifact-access-window' });
    post(frame.contentWindow, SITE, { type: 'rally-annotation-ready' });
    post(frame.contentWindow, SITE, 'rally-artifact-access-window');

    expect(open).not.toHaveBeenCalled();
  });

  it('listens to nothing without a frame address', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { frame, ref } = framed();
    renderHook(() => useArtifactAccessWindow(ref, null, () => undefined));

    post(frame.contentWindow, SITE, { type: 'rally-artifact-access-window' });

    expect(open).not.toHaveBeenCalled();
  });
});
