import type { MobileSnapshot } from './protocol';

/** Whether Home's native dashboard covers its page. Before the page answers,
 * and while its list is still loading, it shows from the saved directory when
 * that directory says Home is a dashboard (`savedDashboard`): a member with no
 * Canvases gets the Marketplace instead, which only the page can draw. After
 * that it shows whenever the page is on its own dashboard. Never over an inline
 * chat, while a tapped canvas or the create flow is opening in the page, or
 * over a screen the page draws outside an organization (`pageScreen`: the
 * organization picker, which reports itself ready without a snapshot). */
export function dashboardVisible({ home, chatOpen, opening, snapshot, savedDashboard, pageScreen }: {
  home: boolean; chatOpen: boolean; opening: boolean;
  snapshot: (Pick<MobileSnapshot, 'view' | 'loading'> & { directoryError?: boolean }) | null;
  /** The saved directory lists a Canvas, or belongs to a device not yet signed in, whose Home is always the dashboard. */
  savedDashboard: boolean; pageScreen: boolean;
}): boolean {
  if (!home || chatOpen || opening) return false;
  if (!snapshot) return savedDashboard && !pageScreen;
  return snapshot.view === 'home' && (savedDashboard || !snapshot.loading || Boolean(snapshot.directoryError));
}
