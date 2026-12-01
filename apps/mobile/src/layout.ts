// 8pt top gap + 44pt control + 12pt breathing room, inside the safe area.
export const FLOATING_HEADER_INSET = 64;

// Regular-width navigation starts at 600pt, including Duo's portrait inner
// window. Window geometry, not
// device identity or hinge angle, also handles tablets and split-screen apps.
export const EXPANDED_LAYOUT_WIDTH = 600;

/** Presentation only: artifact documents receive no native bridge or capability. */
export function artifactInsetScript(top: number): string {
  return `(() => {
    const body = document.body;
    if (!body) return;
    if (!body.hasAttribute('data-rally-mobile-inset')) body.setAttribute('data-rally-mobile-inset', String(parseFloat(getComputedStyle(body).paddingTop) || 0));
    const padding = Number(body.getAttribute('data-rally-mobile-inset'));
    body.style.paddingTop = (padding + ${JSON.stringify(top)}) + 'px';
    document.documentElement.style.setProperty('--rally-overlay-top', ${JSON.stringify(`${top}px`)});
  })(); true;`;
}

/** The docked sidebar's width, before the leading safe area it also covers. */
export const DOCKED_SIDEBAR_WIDTH = 320;

// A window docks the sidebar beside its content once the content keeps at
// least an iPhone's portrait width (~400pt) beside it. That matches where iOS
// itself turns regular-width: iPhone Duo's open display (~890pt beside its
// vertical bar), iPad landscape and a Pro Max in landscape dock; a Pro in
// landscape (~750pt between its notch insets), Duo's portrait inner window and
// a narrow Split View keep the drawer. Window geometry, not device identity.
const DOCKED_LAYOUT_WIDTH = 800;

/** Whether the sidebar docks beside the content rather than sliding over it. */
export function sidebarDocks(width: number, insets: { left: number; right: number }): boolean {
  return width - insets.left - insets.right >= DOCKED_LAYOUT_WIDTH;
}
