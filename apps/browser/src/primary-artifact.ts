/**
 * Which of a canvas's artifacts the canvas shows: the one asked for, else its
 * first site, else its first artifact. One rule, so a pin, the canvas screen
 * and chat's View canvas present the same thing (`docs/mobile-canvas-client.md`).
 */
export function primaryArtifact<T extends { resourceId: string; kind: string }>(artifacts: readonly T[], requested?: string | null): T | undefined {
  return (requested ? artifacts.find((item) => item.resourceId === requested) : undefined)
    ?? artifacts.find((item) => item.kind === 'site')
    ?? artifacts[0];
}
