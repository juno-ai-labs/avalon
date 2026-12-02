import { describe, expect, it } from 'vitest';
import { launchSizeClass, usesSplitView } from './split-decision';

const iphone = { pad: false, hinge: null };
const ipad = { pad: true, hinge: null };
const duoOpen = { pad: false, hinge: 'open' } as const;
const duoClosed = { pad: false, hinge: 'closed' } as const;

describe('split view choice', () => {
  it('docks on iPad and an open iPhone Duo in a regular-width window', () => {
    expect(usesSplitView(ipad, 'regular')).toBe(true);
    expect(usesSplitView(duoOpen, 'regular')).toBe(true);
  });
  it('uses the drawer in a compact window, even on an open Duo in Split View', () => {
    expect(usesSplitView(duoOpen, 'compact')).toBe(false);
    expect(usesSplitView(ipad, 'compact')).toBe(false);
  });
  it('never docks on another iPhone, even when its landscape window is regular', () => {
    expect(usesSplitView(iphone, 'regular')).toBe(false);
  });
});

describe('launch guess', () => {
  it('guesses regular for iPad and an open Duo, compact otherwise', () => {
    expect(launchSizeClass(ipad)).toBe('regular');
    expect(launchSizeClass(duoOpen)).toBe('regular');
    expect(launchSizeClass(duoClosed)).toBe('compact');
    expect(launchSizeClass(iphone)).toBe('compact');
  });
});
