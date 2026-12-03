import { describe, expect, it } from 'vitest';
import { screenPushedInTab, type NavigationStateShape } from './tab-hold';

// Expo Router's root navigator, then the tabs, then each tab's own stack.
const app = (tabs: { routes: NavigationStateShape['routes'] }): NavigationStateShape => ({
  type: 'stack',
  routes: [{ state: { type: 'tab', routes: tabs.routes } }],
});
const stack = (...names: string[]): NavigationStateShape => ({ type: 'stack', routes: names.map((name) => ({ name })) });

describe('screenPushedInTab', () => {
  it('is false while every tab shows its canvas', () => {
    expect(screenPushedInTab(app({ routes: [{ state: stack('index') }, { state: stack('index') }, {}] }))).toBe(false);
  });
  it('is true when any tab, in front or not, has pushed a screen', () => {
    expect(screenPushedInTab(app({ routes: [{ state: stack('index') }, { state: stack('index', 'settings') }] }))).toBe(true);
  });
  it('is false before the navigation container is ready', () => {
    expect(screenPushedInTab(undefined)).toBe(false);
  });
});
