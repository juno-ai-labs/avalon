import { expect, it } from 'vitest';
import { dashboardVisible } from './dashboard-visibility';

const base = { home: true, chatOpen: false, opening: false, snapshot: null, savedDashboard: true, pageScreen: false };
const ready = { view: 'home' as const, loading: false };

it('draws the saved dashboard before Home answers, and nothing when the saved list leaves Home to the page', () => {
  expect(dashboardVisible(base)).toBe(true);
  // No directory, or a member's with no Canvases: Home may be the Marketplace, which only the page draws.
  expect(dashboardVisible({ ...base, savedDashboard: false })).toBe(false);
});

it('keeps waiting while the page is still loading its list, unless the saved list has a dashboard', () => {
  expect(dashboardVisible({ ...base, savedDashboard: false, snapshot: { ...ready, loading: true } })).toBe(false);
  expect(dashboardVisible({ ...base, snapshot: { ...ready, loading: true } })).toBe(true);
  expect(dashboardVisible({ ...base, savedDashboard: false, snapshot: { ...ready, loading: true, directoryError: true } })).toBe(true);
});

it('follows the page once it answers', () => {
  expect(dashboardVisible({ ...base, savedDashboard: false, snapshot: ready })).toBe(true);
  expect(dashboardVisible({ ...base, snapshot: { ...ready, view: 'artifact' } })).toBe(false);
  expect(dashboardVisible({ ...base, snapshot: { ...ready, view: 'create' } })).toBe(false);
});

it('steps aside for the organization picker, which the page draws without a snapshot', () => {
  expect(dashboardVisible({ ...base, pageScreen: true })).toBe(false);
  expect(dashboardVisible({ ...base, pageScreen: true, snapshot: ready })).toBe(true);
});

it('steps aside for an opening canvas, an inline chat, and other tabs', () => {
  expect(dashboardVisible({ ...base, snapshot: ready, opening: true })).toBe(false);
  expect(dashboardVisible({ ...base, snapshot: ready, chatOpen: true })).toBe(false);
  expect(dashboardVisible({ ...base, home: false })).toBe(false);
});
