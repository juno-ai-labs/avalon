import { Slot } from 'expo-router';
import { SplitView } from 'expo-router/unstable-split-view';
import { AppShell } from '../App';
import { DockedSidebar, useSidebarDock } from '../src/SidebarDock';
import { SizeClassProvider, useSplitCollapsed, useSplitView } from '../src/split-device';

/** The root: in a regular-width window, UIKit's split view, with the app's
 * sidebar as its primary column and the routes below in its content column.
 * In a compact window, the routes alone, with Rally's drawer
 * (`src/split-device.tsx`). */
export default function RootLayout() {
  return <SizeClassProvider><AppShell><Routes /></AppShell></SizeClassProvider>;
}

function Routes() {
  return useSplitView() ? <Split /> : <Slot />;
}

function Split() {
  const { split } = useSidebarDock();
  const collapsed = useSplitCollapsed();
  return <SplitView
    topColumnForCollapsing="secondary"
    preferredSplitBehavior="tile"
    displayModeButtonVisibility="never"
    primaryBackgroundStyle="sidebar"
    // The screens and the sidebar inset themselves; the split adding the side
    // insets too doubled the gap beside iPhone Duo's rail.
    horizontalSafeAreaInsets="never"
    // Only mounted in a regular-width window, so a collapse means the size
    // class is out of date: fall back to the drawer.
    onCollapse={collapsed}
    {...split}>
    <SplitView.Column><DockedSidebar /></SplitView.Column>
  </SplitView>;
}
