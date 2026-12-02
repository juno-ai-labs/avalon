/**
 * Where a canvas's own artifact goes when chat opens it. By default nowhere
 * special: the conversation shows it in its side panel. A host that presents
 * artifacts itself (the mobile app, which shows an artifact as its own screen,
 * `docs/mobile-canvas-client.md`) installs a presenter; it answers `true` when
 * it took the artifact, and the panel then stays shut.
 */
type Presenter = (canvasId: string, resourceId: string) => boolean;

let presenter: Presenter | undefined;

/** Installs `next` and returns its removal, which leaves a later presenter in place. */
export function installArtifactPresenter(next: Presenter): () => void {
  presenter = next;
  return () => { if (presenter === next) presenter = undefined; };
}

export function presentArtifact(canvasId: string, resourceId: string): boolean {
  return presenter?.(canvasId, resourceId) ?? false;
}
