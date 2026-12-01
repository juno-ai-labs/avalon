import { SplitView } from 'expo-router/unstable-split-view';
import { AppShell } from '../App';
import { DockedSidebar, useSidebarDock } from '../src/SidebarDock';

/** The root: UIKit's split view, with the app's sidebar as its primary column
 * and the routes below in its content column. Off iOS it renders the routes. */
export default function RootLayout() {
  return <AppShell><Split /></AppShell>;
}

function Split() {
  const { split } = useSidebarDock();
  return <SplitView
    topColumnForCollapsing="secondary"
    preferredSplitBehavior="tile"
    displayModeButtonVisibility="never"
    primaryBackgroundStyle="sidebar"
    {...split}>
    <SplitView.Column><DockedSidebar /></SplitView.Column>
  </SplitView>;
}
