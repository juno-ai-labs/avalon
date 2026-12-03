import { describe, expect, it } from 'vitest';
import { frontTabPushed, pushedTabStacks, type NavigationStateShape } from './tab-hold';

// Expo Router's root navigator, then the tabs, then each tab's own stack.
const app = (index: number, ...tabs: NavigationStateShape[]): NavigationStateShape => ({
  type: 'stack',
  routes: [{ state: { type: 'tab', index, routes: tabs.map((state) => ({ state })) } }],
});
const stack = (key: string, ...names: string[]): NavigationStateShape => ({ type: 'stack', key, routes: names.map((name) => ({ name })) });

describe('frontTabPushed', () => {
  it('is false while the front tab shows its canvas', () => {
    expect(frontTabPushed(app(0, stack('home', 'index'), stack('pin-1', 'index')))).toBe(false);
  });
  it('is true when the front tab has pushed a screen', () => {
    expect(frontTabPushed(app(1, stack('home', 'index'), stack('pin-1', 'index', 'settings')))).toBe(true);
  });
  it('is false when only a tab behind has pushed a screen', () => {
    expect(frontTabPushed(app(1, stack('home', 'index', 'settings'), stack('pin-1', 'index')))).toBe(false);
  });
  it('is false before the navigation container is ready', () => {
    expect(frontTabPushed(undefined)).toBe(false);
  });
});

describe('pushedTabStacks', () => {
  it('names every tab stack with a screen over its canvas, front tab or not', () => {
    const state = app(1, stack('home', 'index', 'settings'), stack('pin-1', 'index'), stack('pin-2', 'index', 'settings', 'diagnostics'));
    expect(pushedTabStacks(state)).toEqual(['home', 'pin-2']);
  });
});
