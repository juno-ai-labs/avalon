import { parseLinkTarget } from '@rally/contracts/links';

/** A canvas to present, at one of its artifacts when one is named. */
export type Presentation = { canvasId: string; artifactId?: string };

/**
 * A notification link the shell presents itself, the way a tap on the canvas
 * anywhere else is presented: a canvas (or one of its artifacts) in the
 * Organization in front. A link to a message opens that canvas's chat, and a
 * link into another Organization switches Organization first; both stay with
 * Home's page, so they are not presentations.
 */
export function notificationPresentation(url: string, appUrl: string, workspaceId: string | undefined): Presentation | null {
  const target = parseLinkTarget(url, { webBaseUrl: appUrl });
  if (target?.kind !== 'canvas' || target.workspaceId !== workspaceId || target.turnId !== undefined) return null;
  return target.artifactId ? { canvasId: target.canvasId, artifactId: target.artifactId } : { canvasId: target.canvasId };
}

/** The tab slot holding a canvas, when the canvas is pinned to one. */
export function pinSlotFor(canvasId: string, routeCanvases: Record<string, string | null>, slots: readonly string[]): string | null {
  return slots.find((slot) => routeCanvases[slot] === canvasId) ?? null;
}
