/** Rally takes no deep links into routes: sign-in returns through the system
 * authentication session and notifications open through their own handler.
 * A launch URL (a development client's, for one) opens Home; any later URL
 * leaves the current screen as it is. */
export function redirectSystemPath({ initial }: { path: string; initial: boolean }): string | null {
  return initial ? '/' : null;
}
