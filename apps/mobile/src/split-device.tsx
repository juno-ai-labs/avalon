import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { getHinge } from 'expo-hinge';
import { RallySizeClassView, type HorizontalSizeClass, type SizeClassChangeEvent } from '../modules/rally-size-class/src/RallySizeClassView';

export const IPAD = Platform.OS === 'ios' && Platform.isPad;

/**
 * Whether this device ever docks the sidebar: iPad and iPhone Duo. Any other
 * iPhone keeps the tab bar, header and drawer at every size, as the product
 * asks; a large iPhone in landscape is regular width, but there the split view
 * floated its column over the header's sidebar button and cut the content short.
 */
const DOCKS_SIDEBAR = IPAD || (Platform.OS === 'ios' && getHinge() !== null);

/**
 * The window's size class before its first report. Only a guess for the first
 * frames, so a launch usually needs no remount: iPad and an open iPhone Duo are
 * usually regular. The report (and every later change) then decides.
 */
function launchSizeClass(): HorizontalSizeClass {
  if (!DOCKS_SIDEBAR) return 'compact';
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
 * Whether UIKit's split view hosts the app now: iPad or iPhone Duo in a
 * regular-width window, where the sidebar fits beside the content. A compact
 * window (a closed Duo, one window of Split View on an open Duo or on iPad,
 * Slide Over) and any other iPhone get plain routes, with the header's sidebar
 * button, the drawer and the edge pull, so the sidebar is never behind the
 * system back button. A change of size class remounts the screens below the
 * root once; the session above them stays.
 */
export function useSplitView(): boolean {
  const regular = useContext(SizeClassContext) === 'regular';
  return DOCKS_SIDEBAR && regular;
}

const styles = StyleSheet.create({ sensor: { position: 'absolute', width: 0, height: 0 } });
