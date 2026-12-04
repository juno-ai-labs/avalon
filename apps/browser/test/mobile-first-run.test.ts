import { describe, expect, it } from 'vitest';
import { leavesFirstRunMarketplace, opensFirstRunMarketplace } from '../src/mobile-first-run';

describe('first-run Marketplace on mobile', () => {
  const member = { onDashboard: true, canvasCount: 0, guest: false, unclaimed: false };
  it('opens for a member whose list arrived empty', () => {
    expect(opensFirstRunMarketplace(member)).toBe(true);
  });
  it('waits for the list, and stays on the dashboard once there is a Canvas', () => {
    expect(opensFirstRunMarketplace({ ...member, canvasCount: undefined })).toBe(false);
    expect(opensFirstRunMarketplace({ ...member, canvasCount: 1 })).toBe(false);
  });
  it('opens only from the dashboard, never for a guest or a device not yet signed in', () => {
    expect(opensFirstRunMarketplace({ ...member, onDashboard: false })).toBe(false);
    expect(opensFirstRunMarketplace({ ...member, guest: true })).toBe(false);
    expect(opensFirstRunMarketplace({ ...member, unclaimed: true })).toBe(false);
  });
  it('gives way to the dashboard when shared Canvases land on the Marketplace it opened', () => {
    expect(leavesFirstRunMarketplace({ autoOpened: true, sharedCount: 1 })).toBe(true);
    expect(leavesFirstRunMarketplace({ autoOpened: true, sharedCount: 0 })).toBe(false);
    // One the person opened, or has already left, stays theirs.
    expect(leavesFirstRunMarketplace({ autoOpened: false, sharedCount: 1 })).toBe(false);
  });
});
