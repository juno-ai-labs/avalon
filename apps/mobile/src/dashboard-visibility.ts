import type { MobileSnapshot } from './protocol';

/** Whether Home's native dashboard covers its page. It shows from the saved
 * directory before the page answers, and whenever the page is on its own
 * dashboard. A saved directory with no Canvases draws nothing: Home is then
 * the Marketplace, which only the page can draw. Never over an inline chat,
 * while a tapped canvas or the create
 * flow is opening in the page, or over a screen the page draws outside an
 * organization (`pageScreen`: the organization picker, which reports itself
 * ready without a snapshot). */
export function dashboardVisible({ home, chatOpen, opening, snapshot, savedCanvases, pageScreen }: {
  home: boolean; chatOpen: boolean; opening: boolean; snapshot: Pick<MobileSnapshot, 'view'> | null;
  /** A saved directory listing at least one Canvas, from this Organization or shared from another. */
  savedCanvases: boolean; pageScreen: boolean;
}): boolean {
  if (!home || chatOpen || opening) return false;
  return snapshot ? snapshot.view === 'home' : savedCanvases && !pageScreen;
}
