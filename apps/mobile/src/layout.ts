// 8pt top gap + 44pt control + 12pt breathing room, inside the safe area.
export const FLOATING_HEADER_INSET = 64;

// Regular-width navigation starts at 600pt, including Duo's portrait inner
// window. Window geometry, not
// device identity or hinge angle, also handles tablets and split-screen apps.
export const EXPANDED_LAYOUT_WIDTH = 600;

/** Presentation only: artifact documents receive no native bridge or capability. */
export function artifactInsetScript(top: number, bottom = 0): string {
  // The page's own padding is recorded once, so a changed inset replaces the
  // last one rather than adding to it.
  return `(() => {
    const body = document.body;
    if (!body) return;
    if (!body.hasAttribute('data-rally-mobile-inset')) body.setAttribute('data-rally-mobile-inset', String(parseFloat(getComputedStyle(body).paddingTop) || 0));
    if (!body.hasAttribute('data-rally-mobile-inset-bottom')) body.setAttribute('data-rally-mobile-inset-bottom', String(parseFloat(getComputedStyle(body).paddingBottom) || 0));
    body.style.paddingTop = (Number(body.getAttribute('data-rally-mobile-inset')) + ${JSON.stringify(top)}) + 'px';
    body.style.paddingBottom = (Number(body.getAttribute('data-rally-mobile-inset-bottom')) + ${JSON.stringify(bottom)}) + 'px';
    document.documentElement.style.setProperty('--rally-overlay-top', ${JSON.stringify(`${top}px`)});
    document.documentElement.style.setProperty('--rally-overlay-bottom', ${JSON.stringify(`${bottom}px`)});
  })(); true;`;
}

/**
 * How far a staged view reaches below its frame. A frame whose bottom edge
 * sits on the window's bottom safe-area line has nothing native below it,
 * only the home indicator (iPad with its tab bar at the top), so the view
 * runs to the window's edge and the page pads itself by the inset instead.
 * A bottom tab bar or the keyboard lifts the frame off that line.
 */
export function stageBottomReach(frame: { y: number; height: number }, windowHeight: number, bottomInset: number): number {
  if (bottomInset <= 0) return 0;
  return Math.abs(frame.y + frame.height - (windowHeight - bottomInset)) < 1 ? bottomInset : 0;
}
