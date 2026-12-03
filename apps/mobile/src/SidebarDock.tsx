import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigationContainerRef } from 'expo-router';
import type { SplitViewProps } from 'expo-router/unstable-split-view';
import { Sidebar } from './Sidebar';
import type { MobileCommand, MobileSnapshot } from './protocol';
import { useSplitView } from './split-device';
import { returnTabsToCanvas } from './tab-reset';

/** What the focused screen would show in its sidebar, and where its commands go. */
export interface SidebarContent {
  snapshot: MobileSnapshot;
  send: (command: MobileCommand) => void;
  openSettings: () => void;
  /** Claims an unclaimed account (`docs/unclaimed-accounts.md`); the sidebar offers it only while `snapshot.unclaimed`. */
  signIn?: () => void;
}

interface Dock {
  /** The window is regular width, so the sidebar is the split view's primary
   * column rather than a drawer (`src/split-device.tsx`). */
  docked: boolean;
  /** The sidebar column is on screen: docked and not hidden by the person. */
  shown: boolean;
  /** Hide or show the sidebar column; UIKit animates the change. */
  toggle: () => void;
  show: (owner: string, content: SidebarContent) => void;
  hide: (owner: string) => void;
  /** Show what the sidebar chose: leave the screens pushed in every tab
   * (Settings, Diagnostics), since the destination may be another tab. */
  leave: () => void;
  /** The props `app/_layout.tsx` gives the split view. */
  split: Pick<SplitViewProps, 'preferredDisplayMode' | 'onDisplayModeWillChange'>;
}

const SidebarDockContext = createContext<Dock | null>(null);
/** Kept apart from the dock, so registering content re-renders only the column. */
const SidebarContentContext = createContext<SidebarContent | null>(null);

export function useSidebarDock(): Dock {
  const dock = useContext(SidebarDockContext);
  if (!dock) throw new Error('SidebarDockProvider is missing');
  return dock;
}

/**
 * The app's sidebar is the primary column of Expo Router's SplitView, a native
 * UISplitViewController (`app/_layout.tsx`), in a regular-width window. UIKit
 * settles the columns either side of iPhone Duo's fold and animates hiding and
 * showing the column; this provider follows its reports. A compact window has
 * no split view (a split there would collapse behind a system back button):
 * each screen keeps its own drawer. The focused screen supplies the column's
 * content with `useDockedSidebarContent`.
 */
export function SidebarDockProvider({ children }: { children: ReactNode }) {
  const docked = useSplitView();
  const [collapsed, setCollapsed] = useState(false);
  const [registration, setRegistration] = useState<{ owner: string; content: SidebarContent } | null>(null);
  const shown = docked && !collapsed;
  const root = useNavigationContainerRef();
  const actions = useMemo(() => ({
    toggle: () => setCollapsed((value) => !value),
    show: (owner: string, next: SidebarContent) => setRegistration({ owner, content: next }),
    hide: (owner: string) => setRegistration((current) => current?.owner === owner ? null : current),
    leave: () => returnTabsToCanvas(root),
  }), [root]);
  const split = useMemo<Dock['split']>(() => ({
    preferredDisplayMode: collapsed ? 'secondaryOnly' : 'oneBesideSecondary',
    // A system gesture can hide or show the sidebar too; follow it.
    onDisplayModeWillChange: ({ nativeEvent }) => setCollapsed(nativeEvent.nextDisplayMode === 'secondaryOnly'),
  }), [collapsed]);
  const dock = useMemo<Dock>(() => ({ docked, shown, split, ...actions }), [docked, shown, split, actions]);
  return <SidebarDockContext value={dock}><SidebarContentContext value={registration?.content ?? null}>{children}</SidebarContentContext></SidebarDockContext>;
}

/** The split view's sidebar column: the focused screen's sidebar, docked. */
export function DockedSidebar() {
  const content = useContext(SidebarContentContext);
  const { leave } = useSidebarDock();
  // The column stays beside Settings and Diagnostics. A destination chosen in
  // it (the sidebar closes for those) is shown, not left behind them.
  return content ? <Sidebar docked visible snapshot={content.snapshot} send={content.send} openSettings={content.openSettings} signIn={content.signIn} close={leave} /> : null;
}

/** Shows this screen's sidebar content in the docked column while it is focused.
 * The last focused screen keeps the column through Settings, which has none. */
export function useDockedSidebarContent(owner: string, focused: boolean, content: SidebarContent | null) {
  const { show, hide } = useSidebarDock();
  useEffect(() => { if (focused && content) show(owner, content); }, [focused, content, owner, show]);
  useEffect(() => { if (!content) hide(owner); }, [content, owner, hide]);
  useEffect(() => () => hide(owner), [owner, hide]);
}
