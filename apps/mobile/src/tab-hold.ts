/** The parts of a navigation state these helpers read. A local type, so the
 * test builds states without React Navigation. */
export type NavigationStateShape = {
  type?: string;
  key?: string;
  index?: number;
  routes: readonly { name?: string; state?: NavigationStateShape }[];
};

/** The tab navigator's state, wherever it sits below the root. */
function tabState(state: NavigationStateShape | undefined): NavigationStateShape | undefined {
  if (!state || state.type === 'tab') return state;
  for (const route of state.routes) {
    const found = tabState(route.state);
    if (found) return found;
  }
  return undefined;
}

/**
 * The keys of the tab stacks that have a screen pushed over their canvas
 * (Settings, Diagnostics, the conversation sheet), front tab or not.
 */
export function pushedTabStacks(state: NavigationStateShape | undefined): string[] {
  return tabState(state)?.routes.flatMap((route) => route.state?.key && route.state.routes.length > 1 ? [route.state.key] : []) ?? [];
}

/**
 * Whether the front tab has a screen pushed over its canvas. Changing which
 * tabs show remounts every tab and drops what they pushed, so pin changes
 * wait while this is true. A screen left open in a tab behind does not hold
 * them: it is dropped, rather than freezing the tab bar until that tab is
 * visited again.
 */
export function frontTabPushed(state: NavigationStateShape | undefined): boolean {
  const tabs = tabState(state);
  const front = tabs?.routes[tabs.index ?? 0];
  return (front?.state?.routes.length ?? 0) > 1;
}
