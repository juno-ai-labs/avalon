import type { ReactNode } from 'react';
import { Slot } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SafeAreaView, Split } from 'react-native-screens/experimental';
import { AppShell } from '../App';
import { DockedSidebar, useSidebarDock } from '../src/SidebarDock';
import { SizeClassProvider, useSplitView } from '../src/split-device';

/** The root: in a regular-width window, UIKit's split view, with the app's
 * sidebar as its primary column and the routes below in its content column.
 * In a compact window, the routes alone (`src/split-device.tsx`). */
export default function RootLayout() {
  return <SizeClassProvider><AppShell><Routes /></AppShell></SizeClassProvider>;
}

function Routes() {
  return useSplitView() ? <SplitRoutes /> : <Slot />;
}

/**
 * The split host Expo Router's `SplitView` wraps, used directly: that wrapper
 * drops the column's appearance events, and the stage needs them to hide while
 * a collapsed split shows the sidebar (`SidebarDock.tsx`). Each column gets
 * the wrapper's own provider, so its insets are the column's. The screens and
 * the sidebar inset themselves sideways; the split adding the side insets too
 * doubled the gap beside iPhone Duo's rail.
 */
function SplitRoutes() {
  const { split, content } = useSidebarDock();
  return <Split.Host
    topColumnForCollapsing="secondary"
    preferredSplitBehavior="tile"
    displayModeButtonVisibility="never"
    primaryBackgroundStyle="sidebar"
    {...split}>
    <Split.Column><Column><DockedSidebar /></Column></Split.Column>
    <Split.Column {...content}><Column><Slot /></Column></Split.Column>
  </Split.Host>;
}

function Column({ children }: { children: ReactNode }) {
  return <SafeAreaView edges={{ left: false, right: false }}><SafeAreaProvider>{children}</SafeAreaProvider></SafeAreaView>;
}
