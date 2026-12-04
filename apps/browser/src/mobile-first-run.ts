/**
 * Whether Home opens the Marketplace on its own: a member whose Canvas list
 * has arrived empty starts there, as desktop's Canvases home does. A guest
 * makes no Canvas, and a device not yet signed in keeps the empty dashboard
 * for its "Already use Rally? Sign in" link. The caller opens it once per
 * page, so leaving the Marketplace returns to the dashboard instead of
 * reopening it.
 */
export function opensFirstRunMarketplace({ onDashboard, canvasCount, guest, unclaimed }: {
  /** Home's dashboard is the page shown; `undefined` count means the list has not arrived. */
  onDashboard: boolean;
  canvasCount: number | undefined;
  guest: boolean;
  unclaimed: boolean;
}): boolean {
  return onDashboard && canvasCount === 0 && !guest && !unclaimed;
}

/**
 * Whether Home leaves a Marketplace it opened on its own, still showing it,
 * because Canvases shared from another Organization arrived. That list comes
 * after this Organization's, so it can land once the Marketplace is up.
 */
export function leavesFirstRunMarketplace({ autoOpened, sharedCount }: { autoOpened: boolean; sharedCount: number }): boolean {
  return autoOpened && sharedCount > 0;
}
