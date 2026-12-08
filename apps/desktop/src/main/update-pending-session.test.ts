import { describe, expect, it } from 'vitest';
import { sessionHeldForUpdate } from './update-pending-session';

const now = Date.parse('2026-12-08T12:00:00.000Z');

describe('sessionHeldForUpdate', () => {
  it('holds a stored session whose access token is still valid', () => {
    const stored = { expiresAt: '2026-12-08T12:05:00.000Z', accessToken: 'live' };
    expect(sessionHeldForUpdate(stored, now)).toEqual({ expiresAt: '2026-12-08T12:05:00.000Z', accessToken: 'live' });
  });

  it('declines an expired one, so an install that never quit still refreshes', () => {
    expect(sessionHeldForUpdate({ expiresAt: '2026-12-07T20:24:00.000Z' }, now)).toBeNull();
  });

  it('declines one expiring at this instant', () => {
    expect(sessionHeldForUpdate({ expiresAt: '2026-12-08T12:00:00.000Z' }, now)).toBeNull();
  });

  it('declines an unreadable expiry rather than holding it forever', () => {
    expect(sessionHeldForUpdate({ expiresAt: 'not-a-date' }, now)).toBeNull();
  });
});
