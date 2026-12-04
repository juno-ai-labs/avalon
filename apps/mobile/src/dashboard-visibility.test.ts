import { expect, it } from 'vitest';
import { dashboardVisible } from './dashboard-visibility';

const base = { home: true, chatOpen: false, opening: false, snapshot: null, savedCanvases: true, pageScreen: false };

it('draws the saved dashboard before Home answers, and nothing without saved Canvases', () => {
  expect(dashboardVisible(base)).toBe(true);
  // No directory, or one with no Canvases: Home may be the Marketplace, which only the page draws.
  expect(dashboardVisible({ ...base, savedCanvases: false })).toBe(false);
});

it('follows the page once it answers', () => {
  expect(dashboardVisible({ ...base, snapshot: { view: 'home' } })).toBe(true);
  expect(dashboardVisible({ ...base, snapshot: { view: 'artifact' } })).toBe(false);
  expect(dashboardVisible({ ...base, snapshot: { view: 'create' } })).toBe(false);
});

it('steps aside for the organization picker, which the page draws without a snapshot', () => {
  expect(dashboardVisible({ ...base, pageScreen: true })).toBe(false);
  expect(dashboardVisible({ ...base, pageScreen: true, snapshot: { view: 'home' } })).toBe(true);
});

it('steps aside for an opening canvas, an inline chat, and other tabs', () => {
  expect(dashboardVisible({ ...base, snapshot: { view: 'home' }, opening: true })).toBe(false);
  expect(dashboardVisible({ ...base, snapshot: { view: 'home' }, chatOpen: true })).toBe(false);
  expect(dashboardVisible({ ...base, home: false })).toBe(false);
});
