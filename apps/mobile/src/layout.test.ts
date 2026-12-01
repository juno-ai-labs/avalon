import { describe, expect, it } from 'vitest';
import { sidebarDocks } from './layout';

describe('docked sidebar', () => {
  it('docks on iPhone Duo open, beside its trailing vertical bar', () => {
    expect(sidebarDocks(951, { left: 0, right: 59 })).toBe(true);
  });
  it('keeps the drawer on an iPhone Pro in landscape, between its notch insets', () => {
    expect(sidebarDocks(874, { left: 62, right: 62 })).toBe(false);
  });
  it('keeps the drawer on the outer display and in Duo portrait', () => {
    expect(sidebarDocks(466, { left: 0, right: 0 })).toBe(false);
    expect(sidebarDocks(669, { left: 0, right: 0 })).toBe(false);
  });
  it('docks from the width the content would keep, not the window alone', () => {
    expect(sidebarDocks(800, { left: 0, right: 0 })).toBe(true);
    expect(sidebarDocks(800, { left: 1, right: 0 })).toBe(false);
  });
});
