/**
 * Escape closes the pencil header's "Who it’s for" menu. CSS opens the menu on
 * hover and on focus, and a menu that covers the page must also close without
 * the pointer or focus moving (WCAG 1.4.13). `data-dismissed` overrides both
 * until the pointer leaves the group or focus moves out of it. Loaded on every
 * page by `site-entry.ts`; a page without the header has nothing to close.
 */
const GROUP = '.home-nav-group';

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (const group of document.querySelectorAll<HTMLElement>(GROUP)) {
    const focused = group.contains(document.activeElement);
    if (!focused && !group.matches(':hover')) continue;
    group.dataset.dismissed = '';
    // Focus on a closing item would be lost; it goes back to "Who it’s for".
    if (focused && document.activeElement !== group.firstElementChild) (group.firstElementChild as HTMLElement | null)?.focus();
  }
});

for (const group of document.querySelectorAll<HTMLElement>(GROUP)) {
  group.addEventListener('pointerleave', () => { delete group.dataset.dismissed; });
  group.addEventListener('focusout', (event) => {
    if (!group.contains(event.relatedTarget as Node | null)) delete group.dataset.dismissed;
  });
}

export {};
