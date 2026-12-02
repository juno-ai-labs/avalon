import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { artifactInsetScript, stageBottomReach } from './layout';

it('reaches the window edge only from a frame that ends on the bottom safe-area line', () => {
  // iPad, tab bar at the top: the frame stops at the home indicator.
  expect(stageBottomReach({ y: 205, height: 955 }, 1180, 20)).toBe(20);
  // iPhone, tab bar at the bottom: the frame stops above it.
  expect(stageBottomReach({ y: 116, height: 675 }, 874, 34)).toBe(0);
  // The keyboard lifts the frame.
  expect(stageBottomReach({ y: 205, height: 600 }, 1180, 20)).toBe(0);
  // No home indicator: nothing to reach past.
  expect(stageBottomReach({ y: 0, height: 1180 }, 1180, 0)).toBe(0);
});

it('pads the page bottom by the inset, keeping its own padding, and replaces rather than adds', () => {
  const attributes = new Map<string, string>();
  const properties = new Map<string, string>();
  const body = { hasAttribute: (key: string) => attributes.has(key), getAttribute: (key: string) => attributes.get(key), setAttribute: (key: string, value: string) => attributes.set(key, value), style: { paddingTop: '0px', paddingBottom: '16px' } };
  const environment = {
    document: { body, documentElement: { style: { setProperty: (name: string, value: string) => properties.set(name, value) } } },
    getComputedStyle: () => ({ paddingTop: body.style.paddingTop, paddingBottom: body.style.paddingBottom }),
  };
  runInNewContext(artifactInsetScript(12, 20), environment);
  expect(body.style.paddingBottom).toBe('36px');
  expect(properties.get('--rally-overlay-bottom')).toBe('20px');
  runInNewContext(artifactInsetScript(12, 0), environment);
  expect(body.style.paddingBottom).toBe('16px');
  expect(properties.get('--rally-overlay-bottom')).toBe('0px');
});
