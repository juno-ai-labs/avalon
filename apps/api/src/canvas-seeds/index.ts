import type { CanvasSeed } from "../services/canvas-seed-service";
import { GETTING_STARTED_WITH_CANVASES } from "./getting-started-with-canvases";

/**
 * Every seed the Worker carries, by key: what a `canvas_seed` job may name.
 * Nothing sends one any more. This and the queue consumer's `canvas_seed`
 * branch stay until no such job is queued or dead-lettered
 * (`docs/canvas-seeds.md`).
 */
export const CANVAS_SEEDS: Readonly<Record<string, CanvasSeed>> = {
  [GETTING_STARTED_WITH_CANVASES.key]: GETTING_STARTED_WITH_CANVASES,
};

