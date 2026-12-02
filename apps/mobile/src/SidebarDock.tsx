import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import type { SplitViewProps } from 'expo-router/unstable-split-view';
import { Sidebar } from './Sidebar';
import type { MobileCommand, MobileSnapshot } from './protocol';
import { useSplitView } from './split-device';

/** What the focused screen would show in its sidebar, and where its commands go. */
export interface SidebarContent {
  snapshot: MobileSnapshot;
  send: (command: MobileCommand) => void;
  openSettings: () => void;
}

interface Dock {
  /** UIKit shows the split view's columns side by side (regular width), not collapsed to one. */
  docked: boolean;
  /** The sidebar column is on screen: docked and not hidden by the person. */
  shown: boolean;
  /** The split view is collapsed (a narrow iPad window): the system back button
   * reaches the sidebar, so Rally shows no sidebar button, drawer or edge pull
   * of its own. */
  systemBack: boolean;
  /** Hide or show the sidebar column; UIKit animates the change. */
  toggle: () => void;
  show: (owner: string, content: SidebarContent) => void;
  hide: (owner: string) => void;
  /** Show what the sidebar chose: leave the screens stacked over the tabs
   * (Settings, Diagnostics) and, when the split is collapsed to one column,
   * bring the content column to the front. */
  leave: () => void;
  /** The props `app/_layout.tsx` gives Expo Router's SplitView. */
  split: Pick<SplitViewProps, 'ref' | 'preferredDisplayMode' | 'onCollapse' | 'onExpand' | 'onDisplayModeWillChange'>;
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
 * UISplitViewController (`app/_layout.tsx`). UIKit decides when the column
 * fits beside the content, settles the columns either side of iPhone Duo's
 * fold, and animates hiding and showing it; this provider follows its reports.
 * A compact window (Duo closed, an iPhone) collapses the split to the content,
 * where each screen keeps its own drawer. The focused screen supplies the
 * column's content with `useDockedSidebarContent`.
 */
export function SidebarDockProvider({ children }: { children: ReactNode }) {
  const splitView = useSplitView();
  // The split starts expanded and reports a collapse after mount (as Expo Router's SplitView assumes).
  const [expanded, setExpanded] = useState(true);
  // A split view mounted again (iPhone Duo unfolded) starts expanded too.
  useEffect(() => { if (splitView) setExpanded(true); }, [splitView]);
  const [collapsed, setCollapsed] = useState(false);
  const [registration, setRegistration] = useState<{ owner: string; content: SidebarContent } | null>(null);
  const host = useRef<{ show: (column: 'primary' | 'supplementary' | 'secondary') => void }>(null);
  const collapsedSplit = useRef(false);
  collapsedSplit.current = systemBackFor(splitView, expanded);
  const docked = splitView && expanded;
  const systemBack = systemBackFor(splitView, expanded);
  const shown = docked && !collapsed;
  const actions = useMemo(() => ({
    toggle: () => setCollapsed((value) => !value),
    show: (owner: string, next: SidebarContent) => setRegistration({ owner, content: next }),
    hide: (owner: string) => setRegistration((current) => current?.owner === owner ? null : current),
    leave: () => {
      if (router.canDismiss()) router.dismissAll();
      if (collapsedSplit.current) host.current?.show('secondary');
    },
  }), []);
  const split = useMemo<Dock['split']>(() => ({
    ref: host,
    preferredDisplayMode: collapsed ? 'secondaryOnly' : 'oneBesideSecondary',
    onCollapse: () => setExpanded(false),
    onExpand: () => setExpanded(true),
    // A system gesture can hide or show the sidebar too; follow it.
    onDisplayModeWillChange: ({ nativeEvent }) => setCollapsed(nativeEvent.nextDisplayMode === 'secondaryOnly'),
  }), [collapsed]);
  const dock = useMemo<Dock>(() => ({ docked, shown, systemBack, split, ...actions }), [docked, shown, systemBack, split, actions]);
  return <SidebarDockContext value={dock}><SidebarContentContext value={registration?.content ?? null}>{children}</SidebarContentContext></SidebarDockContext>;
}

/** The split view's sidebar column: the focused screen's sidebar, docked. */
export function DockedSidebar() {
  const content = useContext(SidebarContentContext);
  const { leave } = useSidebarDock();
  // The column stays beside Settings and Diagnostics, or in front of the
  // content when the split is collapsed. A destination chosen in it (the
  // sidebar closes for those) is shown, not left behind them.
  return content ? <Sidebar docked visible snapshot={content.snapshot} send={content.send} openSettings={content.openSettings} close={leave} /> : null;
}

function systemBackFor(splitView: boolean, expanded: boolean): boolean {
  return splitView && !expanded;
}

/** Shows this screen's sidebar content in the docked column while it is focused.
 * The last focused screen keeps the column through Settings, which has none. */
export function useDockedSidebarContent(owner: string, focused: boolean, content: SidebarContent | null) {
  const { show, hide } = useSidebarDock();
  useEffect(() => { if (focused && content) show(owner, content); }, [focused, content, owner, show]);
  useEffect(() => { if (!content) hide(owner); }, [content, owner, hide]);
  useEffect(() => () => hide(owner), [owner, hide]);
}
