/** The parts of a navigation state `screenPushedInTab` reads. */
export type NavigationStateShape = {
  type?: string;
  routes: readonly { name?: string; state?: NavigationStateShape }[];
};

/**
 * Whether any tab has a screen pushed over its canvas (Settings, Diagnostics,
 * the conversation sheet). Changing which tabs show remounts every tab and
 * drops what they pushed, so pin changes wait while this is true.
 */
export function screenPushedInTab(state: NavigationStateShape | undefined): boolean {
  if (!state) return false;
  if (state.type === 'tab') return state.routes.some((route) => (route.state?.routes.length ?? 0) > 1);
  return state.routes.some((route) => screenPushedInTab(route.state));
}
