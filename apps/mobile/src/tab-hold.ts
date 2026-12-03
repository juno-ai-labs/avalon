/** The parts of a navigation state these helpers read. */
export type NavigationStateShape = {
  type?: string;
  key?: string;
  routes: readonly { name?: string; state?: NavigationStateShape }[];
};

/**
 * The keys of the tab stacks that have a screen pushed over their canvas
 * (Settings, Diagnostics, the conversation sheet), front tab or not.
 */
export function pushedTabStacks(state: NavigationStateShape | undefined): string[] {
  if (!state) return [];
  if (state.type === 'tab') {
    return state.routes.flatMap((route) => route.state?.key && route.state.routes.length > 1 ? [route.state.key] : []);
  }
  return state.routes.flatMap((route) => pushedTabStacks(route.state));
}

/**
 * Whether any tab has a screen pushed over its canvas. Changing which tabs
 * show remounts every tab and drops what they pushed, so pin changes wait
 * while this is true.
 */
export function screenPushedInTab(state: NavigationStateShape | undefined): boolean {
  return pushedTabStacks(state).length > 0;
}
