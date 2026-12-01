import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Split } from 'react-native-screens/experimental';
import { useHinge } from 'expo-hinge';
import { Sidebar } from './Sidebar';
import { DOCKED_SIDEBAR_WIDTH, sidebarDocks } from './layout';
import type { MobileCommand, MobileSnapshot } from './protocol';

/** What the focused screen would show in its sidebar, and where its commands go. */
export interface SidebarContent {
  snapshot: MobileSnapshot;
  send: (command: MobileCommand) => void;
  openSettings: () => void;
}

interface Dock {
  /** UIKit shows the split's columns side by side (regular width), not collapsed to one. */
  docked: boolean;
  /** The sidebar column is on screen: docked and not hidden by the person. */
  shown: boolean;
  /** Hide or show the sidebar column; UIKit animates the change. */
  toggle: () => void;
  show: (owner: string, content: SidebarContent) => void;
  hide: (owner: string) => void;
}

const SidebarDockContext = createContext<Dock>({ docked: false, shown: false, toggle: () => undefined, show: () => undefined, hide: () => undefined });

export function useSidebarDock(): Dock { return useContext(SidebarDockContext); }

/**
 * On iOS the app sits in the secondary column of a native UISplitViewController
 * (react-native-screens' SplitHost) and the sidebar in its primary column, so
 * UIKit owns when the sidebar fits beside the content, how it shows and hides,
 * and how the columns meet the fold. A compact window (Duo closed, any iPhone
 * in portrait) collapses the split to the app, which keeps each screen's own
 * drawer. The focused screen supplies the column's content with
 * `useDockedSidebarContent`.
 *
 * The split always has the same two columns, so folding never remounts the
 * app's screens, WebViews or drafts.
 */
export function SidebarDock({ background, children }: { background: string; children: ReactNode }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const hinge = useHinge();
  // UIKit reports expanding and collapsing; until its first report, guess from the window.
  const [expanded, setExpanded] = useState(() => sidebarDocks(width, insets));
  const [collapsed, setCollapsed] = useState(false);
  const [content, setContent] = useState<{ owner: string; content: SidebarContent } | null>(null);
  const docked = Platform.OS === 'ios' && expanded;
  const shown = docked && !collapsed;
  const actions = useMemo(() => ({
    toggle: () => setCollapsed((value) => !value),
    show: (owner: string, next: SidebarContent) => setContent({ owner, content: next }),
    hide: (owner: string) => setContent((current) => current?.owner === owner ? null : current),
  }), []);
  const dock = useMemo<Dock>(() => ({ docked, shown, ...actions }), [docked, shown, actions]);
  if (Platform.OS !== 'ios') return <SidebarDockContext value={dock}>{children}</SidebarDockContext>;
  // Book posture: a Duo partly open with its fold down the window's middle.
  // The sidebar takes the leading half, so each column sits on its own panel.
  const book = hinge?.status === 'partiallyOpen' && width > height;
  const column = content?.content;
  return <SidebarDockContext value={dock}>
    <Split.Host
      // Shows where system bars inset the content (the Duo's side bar, the home
      // indicator, the fold): the artifact in front bleeds into those edges.
      style={{ backgroundColor: background }}
      topColumnForCollapsing="secondary"
      preferredSplitBehavior="tile"
      preferredDisplayMode={collapsed ? 'secondaryOnly' : 'oneBesideSecondary'}
      displayModeButtonVisibility="never"
      primaryBackgroundStyle="sidebar"
      columnMetrics={book
        ? { preferredPrimaryColumnWidthOrFraction: 0.5, maximumPrimaryColumnWidth: width }
        : { preferredPrimaryColumnWidthOrFraction: DOCKED_SIDEBAR_WIDTH }}
      onCollapse={() => setExpanded(false)}
      onExpand={() => setExpanded(true)}
      // A system gesture can hide or show the sidebar too; follow it.
      onDisplayModeWillChange={({ nativeEvent }) => setCollapsed(nativeEvent.nextDisplayMode === 'secondaryOnly')}>
      <Split.Column>
        <SafeAreaProvider>{column && <Sidebar docked visible snapshot={column.snapshot} send={column.send} openSettings={column.openSettings} close={() => undefined} />}</SafeAreaProvider>
      </Split.Column>
      <Split.Column>
        {/* Screens in the content column read its own insets: the sidebar column covers the leading one. */}
        <View style={styles.fill}><SafeAreaProvider>{children}</SafeAreaProvider></View>
      </Split.Column>
    </Split.Host>
  </SidebarDockContext>;
}

/** Shows this screen's sidebar content in the docked column while it is focused.
 * The last focused screen keeps the column through Settings, which has none. */
export function useDockedSidebarContent(owner: string, focused: boolean, content: SidebarContent | null) {
  const { show, hide } = useSidebarDock();
  useEffect(() => { if (focused && content) show(owner, content); }, [focused, content, owner, show]);
  useEffect(() => { if (!content) hide(owner); }, [content, owner, hide]);
  useEffect(() => () => hide(owner), [owner, hide]);
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
