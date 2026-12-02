import type { MobileSnapshot } from './protocol';

/** Whether Home's native dashboard covers its page. It shows from the saved
 * directory before the page answers, and whenever the page is on its own
 * dashboard; never over an inline chat, while a tapped canvas or the create
 * flow is opening in the page, or over a screen the page draws outside an
 * organization (`pageScreen`: the organization picker, which reports itself
 * ready without a snapshot). */
export function dashboardVisible({ home, chatOpen, opening, snapshot, hasDirectory, pageScreen }: {
  home: boolean; chatOpen: boolean; opening: boolean; snapshot: Pick<MobileSnapshot, 'view'> | null; hasDirectory: boolean; pageScreen: boolean;
}): boolean {
  if (!home || chatOpen || opening) return false;
  return snapshot ? snapshot.view === 'home' : hasDirectory && !pageScreen;
}
