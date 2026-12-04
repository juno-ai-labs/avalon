import { describe, expect, it } from 'vitest';
import { homeShowsMarketplace } from '../src/mobile-home-marketplace';

describe('Home as the Marketplace on mobile', () => {
  const member = { canvasCount: 0, guest: false, unclaimed: false };
  it('is the Marketplace for a member whose list arrived empty', () => {
    expect(homeShowsMarketplace(member)).toBe(true);
  });
  it('waits for the list, and is the dashboard once any Canvas is listed', () => {
    expect(homeShowsMarketplace({ ...member, canvasCount: undefined })).toBe(false);
    expect(homeShowsMarketplace({ ...member, canvasCount: 1 })).toBe(false);
  });
  it('keeps the dashboard for a guest and for a device not yet signed in', () => {
    expect(homeShowsMarketplace({ ...member, guest: true })).toBe(false);
    expect(homeShowsMarketplace({ ...member, unclaimed: true })).toBe(false);
  });
});
