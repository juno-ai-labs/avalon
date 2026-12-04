/**
 * Whether Home is the Marketplace: a member whose Canvas list has arrived
 * with nothing in it, as desktop's Canvases home is. A guest makes no Canvas,
 * and a device not yet signed in keeps the empty dashboard for its "Already
 * use Rally? Sign in" link. Canvases shared from other Organizations count
 * once they arrive; they are not waited for, because their push may never come.
 */
export function homeShowsMarketplace({ canvasCount, guest, unclaimed }: {
  /** `undefined` until this Organization's list has arrived. */
  canvasCount: number | undefined;
  guest: boolean;
  unclaimed: boolean;
}): boolean {
  return canvasCount === 0 && !guest && !unclaimed;
}
