import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import { asWorkstreamId } from '@rally/contracts';
import { mobileTurnTarget } from './mobile-session';
import { mobileCapability, postMobileEvent } from './mobile-bridge';
import { CANVAS_ARTIFACT_PICKER_CAPABILITY } from '../../mobile/src/protocol';
import { installArtifactPresenter } from '../../desktop/src/renderer/lib/artifact-presenter';
import { useMobileCanvasDetail } from './mobile-canvas-detail';
import type { Descriptor } from './mobile';
import { useAppSession } from '../../desktop/src/renderer/lib/app-session';
import { useWorkspaceMembers } from '../../desktop/src/renderer/lib/workspace-members';
import { ConversationSurface } from '../../desktop/src/renderer/screens/conversation-surface';
import { WorkstreamComposer } from '../../desktop/src/renderer/components/workstream-composer';
import { useFileAttachments } from '../../desktop/src/renderer/lib/use-file-attachments';
import { AttachmentLightbox } from '../../desktop/src/renderer/components/attachment-lightbox';
import type { AttachmentPreview } from '../../desktop/src/renderer/components/attachments';
import { uuidV7 } from '../../desktop/src/renderer/lib/telemetry';
import { ConversationVisibilityContext } from '../../desktop/src/renderer/lib/conversation-visibility';
import { CanvasMarketplace } from '../../desktop/src/renderer/components/canvas-template-picker';
import { ErrorNotice } from '@rally/ui/components/error-notice';
import { haptic } from '../../desktop/src/renderer/lib/haptics';
import { primaryArtifact } from './primary-artifact';

/** The mentions a composer hands its send. */
type MentionDrafts = Parameters<React.ComponentProps<typeof WorkstreamComposer>['onSend']>[1];

/** The shared "Ask Rally or the people here…" overflows a 375pt phone's composer at 17pt. */
const MOBILE_COMPOSER_PLACEHOLDER = 'Ask Rally or the team…';

export function MobileConversation({ id, active, describe }: { id: string; active: boolean; describe: (id: string, descriptor: Descriptor) => void }) {
  const detail = useMobileCanvasDetail(id, active);
  const location = useLocation();
  const scrollToTurn = useMemo(() => mobileTurnTarget(location.search), [location.search]);
  const artifacts = detail.data?.artifacts;
  const resource = primaryArtifact(artifacts ?? []);
  useEffect(() => {
    if (active && detail.data) describe(id, { title: detail.data.title, view: 'conversation', artifactId: resource?.resourceId ?? null, artifactPicker: false });
  }, [active, describe, id, detail.data, resource]);
  // A shell that presents artifacts as screens of their own takes this
  // canvas's artifacts when chat opens one, and leaves chat to show it; any
  // other resource (an uploaded file) keeps the conversation's side panel.
  const presents = mobileCapability(CANVAS_ARTIFACT_PICKER_CAPABILITY);
  const known = useRef(artifacts);
  known.current = artifacts;
  useEffect(() => {
    if (!active || !presents) return;
    return installArtifactPresenter((canvasId, resourceId) => {
      if (canvasId !== id || !known.current?.some((item) => item.resourceId === resourceId)) return false;
      postMobileEvent({ type: 'open-canvas', id, artifactId: resourceId });
      return true;
    });
  }, [active, presents, id]);
  // A canvas's first artifact, published while its chat is in front, is shown
  // at once: the artifact is what the canvas is for. Chat is a button away.
  // The count is a baseline. A chat shown again after being hidden holds a
  // read from before it hid, and an artifact published meanwhile is not news,
  // so it counts only from a read made after it came back; reopening a kept
  // chat costs no read of its own, so that is the next publication's.
  const artifactCount = useRef<number | null>(null);
  const shownAgainAt = useRef<number | null>(null);
  const hidden = useRef(false);
  useEffect(() => {
    if (!active) { artifactCount.current = null; hidden.current = true; return; }
    if (!hidden.current) return;
    hidden.current = false;
    shownAgainAt.current = Date.now();
  }, [active]);
  useEffect(() => {
    if (!artifacts || !active || detail.isFetching) return;
    if (shownAgainAt.current !== null && detail.dataUpdatedAt < shownAgainAt.current) return;
    const before = artifactCount.current;
    artifactCount.current = artifacts.length;
    if (presents && before === 0 && resource) {
      haptic('success');
      postMobileEvent({ type: 'open-canvas', id, artifactId: resource.resourceId });
    }
  }, [artifacts, active, presents, id, resource, detail.isFetching, detail.dataUpdatedAt]);
  return <ConversationVisibilityContext value={active}><div className="mobile-conversation-stack">{resource && <button className="mobile-view-canvas" onClick={() => postMobileEvent({ type: 'open-canvas', id, artifactId: resource.resourceId })}>View canvas <ArrowUpRight size={15} aria-hidden="true" /></button>}<ConversationSurface parentKind="canvas" parentId={id} substreamId="0" embedded composerPlaceholder={MOBILE_COMPOSER_PLACEHOLDER} scrollToTurn={active ? scrollToTurn : null} /></div></ConversationVisibilityContext>;
}

/**
 * The create flow: a prompt form, or, opened from the dashboard's Marketplace,
 * the template catalog. A template's prompt is sent as the Canvas's first
 * message exactly as typed text is, through the same reservation and receipts.
 */
export function CreateCanvas({ created, marketplace = false }: { created: (id: string) => void; marketplace?: boolean }) {
  const { api, session } = useAppSession();
  const [sending, setSending] = useState(false);
  const guest = session?.workspace?.accessClass === 'guest';
  const roster = useWorkspaceMembers(api, { enabled: !guest });
  const members = roster.data ?? [];
  const participants = members.filter((member) => member.id === session?.user.id);
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<AttachmentPreview | null>(null);
  const draftKey = `mobile-canvas:${session?.workspace?.id}:${session?.user.id}:new`;
  const attachments = useFileAttachments(api, draftKey);
  const fileInput = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ signature: string; operationId: string; workstreamId: string; clientMessageId: string } | null>(null);
  const blocked = sending || (!guest && !roster.data);
  // One failure flag serves both modes; a failed template must not greet the prompt form, nor the reverse.
  useEffect(() => setFailed(false), [marketplace]);
  // An unchanged retry replays its receipts; a changed one keeps the reserved Canvas.
  const begin = async (text: string, mentions: MentionDrafts, participantIds: string[], attachmentIds: string[]): Promise<void> => {
    if (!api) return;
    const request = { openingMessage: text, mentions, participantIds, attachmentIds };
    const signature = JSON.stringify(request);
    if (attempt.current?.signature !== signature) attempt.current = { signature, operationId: uuidV7(), workstreamId: attempt.current?.workstreamId ?? uuidV7(), clientMessageId: uuidV7() };
    const result = await api.createCanvas({ canvasId: asWorkstreamId(attempt.current.workstreamId) });
    await api.sendConversationMessage(result.canvasId, {
      text, clientMessageId: attempt.current.clientMessageId, attachmentIds, confirmedParticipantUserIds: participantIds,
      // Undefined until the roster loads: the API then reads it itself, if the text mentions anyone.
      mentions: await api.messageMentionPayload(text, mentions, roster.data),
    }, attempt.current.operationId);
    created(result.canvasId);
  };
  if (marketplace) {
    // A guest makes no Canvas (`canvas_create_member_required`), as desktop's Marketplace knows.
    if (guest) return <div className="mobile-marketplace"><h1>Marketplace</h1><p>Only members of this organization can start a Canvas.</p></div>;
    // A template mentions no one, so it needs no roster: only a send in flight holds it.
    return <MobileMarketplace disabled={sending} failed={failed} onStart={async (prompt) => {
      if (sending) return;
      setSending(true); setFailed(false);
      try { await begin(prompt, [], [], []); } catch { setFailed(true); haptic('error'); } finally { setSending(false); }
    }} />;
  }
  return <div className="mobile-create"><Sparkles size={36} strokeWidth={1.2} /><h1>What would you<br />like to make?</h1><p>A plan, a tiny tool, a space for something you love. Start with an idea.</p>
    <div className="mobile-create-composer has-message-capsule"><WorkstreamComposer
      api={api ?? undefined}
      placeholder="Describe what you’d like…" ariaLabel="Describe your canvas" submitLabel="Create canvas" draftKey={draftKey}
      workstream={{ participants, scope: 'personal', harnessStatus: 'completed' }} members={members}
      fileInputRef={fileInput} sending={sending} sendBlocked={blocked} uploading={attachments.uploading} attachments={attachments.attachments}
      onAttach={attachments.addFiles} onOpenAttachment={setPreview} onRemoveAttachment={attachments.removeAttachment} onRetryAttachment={attachments.retryAttachment}
      error={failed ? 'Your canvas couldn’t be created. Your draft is safe; try again.' : attachments.error}
      onStop={async () => undefined}
      onSend={async (text, mentions, participantIds = []) => {
        if (!api || sending) return;
        setSending(true); setFailed(false);
        let lease: Awaited<ReturnType<typeof attachments.leaseReady>> | undefined;
        try {
          lease = await attachments.leaseReady();
          await begin(text, mentions, participantIds, lease.attachments.flatMap((item) => item.resource ? [item.resource.id] : []));
          attachments.commitLease(lease.leaseId);
        } catch (error) { if (lease) await attachments.restoreLease(lease.leaseId); setFailed(true); haptic('error'); throw error; }
        finally { setSending(false); }
      }} />
    </div><AttachmentLightbox preview={preview} onClose={() => setPreview(null)} />
  </div>;
}

/** The Marketplace on a phone: desktop's catalog under the mobile page's own heading. */
function MobileMarketplace({ disabled, failed, onStart }: { disabled: boolean; failed: boolean; onStart: (prompt: string) => void }) {
  return <div className="mobile-marketplace">
    <h1>Marketplace</h1><p>Templates to start a Canvas from. Pick one and Rally builds it with you.</p>
    {failed && <ErrorNotice title="Your canvas couldn’t be created">Check your connection and pick the template again.</ErrorNotice>}
    <CanvasMarketplace disabled={disabled} onStart={onStart} />
  </div>;
}
