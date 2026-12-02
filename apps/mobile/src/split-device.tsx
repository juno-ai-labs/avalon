import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { getHinge } from 'expo-hinge';
import { RallySizeClassView, type HorizontalSizeClass, type SizeClassChangeEvent } from '../modules/rally-size-class/src/RallySizeClassView';

export const IPAD = Platform.OS === 'ios' && Platform.isPad;

/**
 * The window's size class before its first report. Only a guess for the first
 * frames, so a launch usually needs no remount: iPad and an open iPhone Duo are
 * usually regular. The report (and every later change) then decides.
 */
function launchSizeClass(): HorizontalSizeClass {
  if (Platform.OS !== 'ios') return 'compact';
  if (IPAD) return 'regular';
  const hinge = getHinge();
  return hinge && hinge.status !== 'closed' ? 'regular' : 'compact';
}

const SizeClassContext = createContext<HorizontalSizeClass>('compact');

/**
 * Follows the window's horizontal size class, the one UIKit collapses a split
 * view by. `RallySizeClassView` reports it from the app's root, outside the
 * split view, whose columns see narrower traits than the window.
 */
export function SizeClassProvider({ children }: { children: ReactNode }) {
  const [sizeClass, setSizeClass] = useState(launchSizeClass);
  const report = useCallback((event: SizeClassChangeEvent) => setSizeClass(event.nativeEvent.horizontal), []);
  return <SizeClassContext value={sizeClass}>
    {children}
    {RallySizeClassView && <RallySizeClassView pointerEvents="none" style={styles.sensor} onSizeClassChange={report} />}
  </SizeClassContext>;
}

/**
 * Whether UIKit's split view hosts the app now: a regular-width window, where
 * the sidebar fits beside the content (iPad, iPhone Duo open, a large iPhone
 * in landscape). A compact window (any iPhone in portrait, a closed Duo, one
 * window of Split View on an open Duo or on iPad, Slide Over) gets plain
 * routes, with the header's sidebar button, the drawer and the edge pull, so
 * the sidebar is never behind the system back button. A change of size class
 * remounts the screens below the root once; the session above them stays.
 */
export function useSplitView(): boolean {
  return useContext(SizeClassContext) === 'regular';
}

const styles = StyleSheet.create({ sensor: { position: 'absolute', width: 0, height: 0 } });
