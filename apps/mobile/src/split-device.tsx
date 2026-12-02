import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { getHinge } from 'expo-hinge';
import { RallySizeClassView, type HorizontalSizeClass, type SizeClassChangeEvent } from '../modules/rally-size-class/src/RallySizeClassView';
import { docksSidebar, launchSizeClass, usesSplitView, type LayoutDevice } from './split-decision';

export const IPAD = Platform.OS === 'ios' && Platform.isPad;

function layoutDevice(): LayoutDevice {
  const hinge = Platform.OS === 'ios' ? getHinge() : null;
  return { pad: IPAD, hinge: hinge ? (hinge.status === 'closed' ? 'closed' : 'open') : null };
}

/** The device at launch. Its hinge state goes stale, but only the launch guess
 * reads that, and it reads it afresh. */
const DEVICE = layoutDevice();
const DOCKS_SIDEBAR = docksSidebar(DEVICE);

interface SizeClassState {
  sizeClass: HorizontalSizeClass;
  /** The mounted split view collapsed, so the window is compact whatever was guessed. */
  collapsed: () => void;
}

const SizeClassContext = createContext<SizeClassState>({ sizeClass: 'compact', collapsed: () => {} });

/**
 * Follows the window's horizontal size class, the one UIKit collapses a split
 * view by. `RallySizeClassView` reports it from the app's root, outside the
 * split view, whose columns see narrower traits than the window. Only a
 * device that can dock the sidebar mounts it.
 */
export function SizeClassProvider({ children }: { children: ReactNode }) {
  const [sizeClass, setSizeClass] = useState(() => launchSizeClass(layoutDevice()));
  const report = useCallback((event: SizeClassChangeEvent) => setSizeClass(event.nativeEvent.horizontal), []);
  const collapsed = useCallback(() => setSizeClass('compact'), []);
  const state = useMemo(() => ({ sizeClass, collapsed }), [sizeClass, collapsed]);
  return <SizeClassContext value={state}>
    {children}
    {DOCKS_SIDEBAR && RallySizeClassView && <RallySizeClassView pointerEvents="none" style={styles.sensor} onSizeClassChange={report} />}
  </SizeClassContext>;
}

/**
 * Whether UIKit's split view hosts the app now: iPad or iPhone Duo in a
 * regular-width window. Everything else gets plain routes and the drawer
 * (`src/split-decision.ts`). A change remounts the screens below the root.
 */
export function useSplitView(): boolean {
  return usesSplitView(DEVICE, useContext(SizeClassContext).sizeClass);
}

/** For the split view's `onCollapse`: a wrong launch guess, or a report not yet
 * in, must not leave a collapsed split mounted. */
export function useSplitCollapsed(): () => void {
  return useContext(SizeClassContext).collapsed;
}

const styles = StyleSheet.create({ sensor: { position: 'absolute', width: 0, height: 0 } });
