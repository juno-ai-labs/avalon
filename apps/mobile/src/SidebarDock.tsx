import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, LayoutAnimation, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useHinge } from 'expo-hinge';
import { Sidebar } from './Sidebar';
import { sidebarDocks } from './layout';
import type { MobileCommand, MobileSnapshot } from './protocol';

/** What the focused screen would show in its sidebar, and where its commands go. */
export interface SidebarContent {
  snapshot: MobileSnapshot;
  send: (command: MobileCommand) => void;
  openSettings: () => void;
  /** Opens the shown artifact's conversation; the column carries it in place of the floating button. */
  chat?: () => void;
}

interface Dock {
  /** The window is wide enough to keep the sidebar beside the content. */
  docked: boolean;
  /** The docked column is on screen: docked and not collapsed by the person. */
  shown: boolean;
  /** Collapse or expand the docked column, as a split view's sidebar button does. */
  toggle: () => void;
  show: (owner: string, content: SidebarContent) => void;
  hide: (owner: string) => void;
}

const SidebarDockContext = createContext<Dock>({ docked: false, shown: false, toggle: () => undefined, show: () => undefined, hide: () => undefined });

export function useSidebarDock(): Dock { return useContext(SidebarDockContext); }

/**
 * A wide window keeps the sidebar docked at the leading edge, beside every
 * screen of the app, the way an iPad or Duo split view keeps its sidebar
 * column. A narrow one keeps each screen's own drawer. The focused screen
 * supplies the column's content with `useDockedSidebarContent`.
 *
 * The tree around `children` never changes shape, so docking on unfold and
 * undocking on fold keep every screen, WebView and draft mounted.
 */
export function SidebarDock({ children }: { children: ReactNode }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const hinge = useHinge();
  // Book posture: a Duo partly open with its fold running down the window's
  // middle. The sidebar takes the leading half, so neither pane spans the fold.
  // A portrait window folds across, not down, and keeps the width rule.
  const book = Platform.OS === 'ios' && hinge?.status === 'partiallyOpen' && width > height;
  // iOS only: Android tablets and foldables keep the drawer until checked on a device.
  const docked = book || (Platform.OS === 'ios' && sidebarDocks(width, insets));
  const [collapsed, setCollapsed] = useState(false);
  const [content, setContent] = useState<{ owner: string; content: SidebarContent } | null>(null);
  const reduceMotion = useRef(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { reduceMotion.current = value; });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => { reduceMotion.current = value; });
    return () => subscription.remove();
  }, []);
  const shown = docked && !collapsed;
  // Stable, so registering screens do not re-run their effects on every fold.
  const actions = useMemo(() => ({
    toggle: () => {
      // One native layout pass moves the column and the content together.
      if (!reduceMotion.current) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
      setCollapsed((value) => !value);
    },
    show: (owner: string, next: SidebarContent) => setContent({ owner, content: next }),
    hide: (owner: string) => setContent((current) => current?.owner === owner ? null : current),
  }), []);
  const dock = useMemo<Dock>(() => ({ docked, shown, ...actions }), [docked, shown, actions]);
  const column = shown && content ? content.content : null;
  return <SidebarDockContext value={dock}>
    <View style={styles.row}>
      {column && <Sidebar docked={{ hide: dock.toggle, chat: column.chat, width: book ? width / 2 : undefined }} visible snapshot={column.snapshot} send={column.send} openSettings={column.openSettings} close={() => undefined} />}
      {/* Screens beside the column read their own insets: the column already covers the leading one. */}
      <View style={styles.fill}><SafeAreaProvider>{children}</SafeAreaProvider></View>
    </View>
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

const styles = StyleSheet.create({ row: { flex: 1, flexDirection: 'row' }, fill: { flex: 1 } });
