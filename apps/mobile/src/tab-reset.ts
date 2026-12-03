import type { useNavigationContainerRef } from 'expo-router';
import { StackActions } from 'expo-router/react-navigation';
import { pushedTabStacks } from './tab-hold';

/** Returns every tab to its canvas. Each tab keeps its own stack, so a screen
 * left open in a tab behind would cover what opens there next. */
export function returnTabsToCanvas(root: ReturnType<typeof useNavigationContainerRef>) {
  if (!root.isReady()) return;
  for (const target of pushedTabStacks(root.getRootState())) root.dispatch({ ...StackActions.popToTop(), target });
}
