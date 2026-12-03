import { describe, expect, it } from 'vitest';
import { pushedTabStacks, screenPushedInTab, type NavigationStateShape } from './tab-hold';

// Expo Router's root navigator, then the tabs, then each tab's own stack.
const app = (tabs: { routes: NavigationStateShape['routes'] }): NavigationStateShape => ({
  type: 'stack',
  routes: [{ state: { type: 'tab', routes: tabs.routes } }],
});
const stack = (key: string, ...names: string[]): NavigationStateShape => ({ type: 'stack', key, routes: names.map((name) => ({ name })) });

describe('screenPushedInTab', () => {
  it('is false while every tab shows its canvas', () => {
    expect(screenPushedInTab(app({ routes: [{ state: stack('home', 'index') }, { state: stack('pin-1', 'index') }, {}] }))).toBe(false);
  });
  it('is true when any tab, in front or not, has pushed a screen', () => {
    expect(screenPushedInTab(app({ routes: [{ state: stack('home', 'index') }, { state: stack('pin-1', 'index', 'settings') }] }))).toBe(true);
  });
  it('is false before the navigation container is ready', () => {
    expect(screenPushedInTab(undefined)).toBe(false);
  });
});

describe('pushedTabStacks', () => {
  it('names every tab stack with a screen over its canvas, front tab or not', () => {
    const state = app({ routes: [{ state: stack('home', 'index', 'settings') }, { state: stack('pin-1', 'index') }, { state: stack('pin-2', 'index', 'settings', 'diagnostics') }] });
    expect(pushedTabStacks(state)).toEqual(['home', 'pin-2']);
  });
});
