/**
 * The stored session a refresh may hand back, unrotated, while a downloaded
 * update is being installed — or null when only a real refresh will do.
 *
 * Installing holds refreshes so Squirrel does not terminate the process in the
 * middle of rotating the refresh credential. That hold assumes the process is
 * about to exit. When `quitAndInstall` returns without quitting, nothing clears
 * it, and a hold that hands back an access token the service has already
 * rejected strands the app: every request replays the same expired bearer, the
 * sockets reconnect on `invalid_session` without end, and main never contacts
 * `/auth/refresh` to find out whether the session is over. A token that is
 * still valid is safe to hand back; an expired one never is.
 */
export function sessionHeldForUpdate<T extends { expiresAt: string }>(stored: T, now: number): T | null {
  return Date.parse(stored.expiresAt) > now ? stored : null;
}
