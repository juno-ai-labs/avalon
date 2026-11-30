import { IdSchema, WorkspaceAttentionSchema } from "@rally/contracts";
import { z } from "zod";
import { deferredZodSchema } from "@rally/contracts/deferred-zod-schema";

export const WorkspaceAttentionRequestSchema = deferredZodSchema(() => z.strictObject({
  workspaceId: IdSchema,
  userId: IdSchema,
  /** Decides which conversations `readerAttentionCount` may count, as the sidebar's listing does. */
  accessClass: z.enum(["member", "guest"]).optional(),
}));

export const WorkspaceAttentionResultSchema = deferredZodSchema(() => WorkspaceAttentionSchema.strict());

export const WorkspaceDirectoryNotificationRequestSchema = deferredZodSchema(() => z.strictObject({
  workspaceId: IdSchema,
  workstreamId: IdSchema,
  userId: IdSchema,
}));

export const WorkspaceDirectoryNotificationStateSchema = deferredZodSchema(() => z.strictObject({
  authorityGeneration: z.number().int().positive(),
  listable: z.boolean(),
  title: z.string().min(1).max(500),
}));

/**
 * The one resource a shared link names, for the public handoff page's heading.
 * A Breakout names its Channel too, because breakouts are keyed by both.
 */
export const WorkspaceLinkTitleRequestSchema = deferredZodSchema(() => z.strictObject({
  workspaceId: IdSchema,
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("canvas"), canvasId: IdSchema }),
    z.strictObject({ kind: z.literal("sidekick"), sidekickId: IdSchema }),
  ]),
}));
export type WorkspaceLinkTitleRequest = z.infer<typeof WorkspaceLinkTitleRequestSchema>;

export type WorkspaceAttentionRequest = z.infer<typeof WorkspaceAttentionRequestSchema>;
export type WorkspaceAttentionResult = z.infer<typeof WorkspaceAttentionResultSchema>;
export type WorkspaceDirectoryNotificationRequest = z.infer<typeof WorkspaceDirectoryNotificationRequestSchema>;
export type WorkspaceDirectoryNotificationState = z.infer<typeof WorkspaceDirectoryNotificationStateSchema>;
