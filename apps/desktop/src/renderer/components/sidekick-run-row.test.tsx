import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { applyVersionedSidebarList } from '../lib/sidebar-list-store';
import { mountAppStylesheet } from '../test/app-stylesheet';
import type { Message } from '../lib/types';
import type * as UseWorkstreamSocket from '../lib/use-workstream-socket';
import { transcriptOverlaysQueryKey, type TranscriptOverlay } from '../lib/transcript';
import { SidekickRunRow } from './sidekick-run-row';

const SIDEKICK = '00000000-0000-7000-8000-0000000000aa';
const RUN = '00000000-0000-7000-8000-0000000000bb';

const answerElicitation = vi.hoisted(() => vi.fn());
const socketOpenedFor = vi.hoisted(() => vi.fn());

vi.mock('../lib/collaboration-session', () => ({ useCollaborationSession: () => ({ api: {} }) }));
vi.mock('../lib/use-workstream-socket', async (importOriginal) => ({
  ...await importOriginal<typeof UseWorkstreamSocket>(),
  useWorkstreamSocket: (_api: unknown, parentId: string, _enabled: boolean, _reason: string, _lease: unknown, _open: boolean, substreamId: string) => {
    socketOpenedFor(parentId, substreamId);
    return { answerElicitation };
  },
}));

function runRow(state: 'needs_input' | 'running' | 'failed', reply = ''): Message {
  return {
    id: 'row-1',
    workstreamId: SIDEKICK,
    authorType: 'system',
    messageType: 'automation_activation',
    text: '',
    createdAt: '2026-11-08T10:00:00.000Z',
    automationActivation: {
      automationId: SIDEKICK,
      automationName: 'Incident triage',
      runId: RUN,
      trigger: 'manual',
      run: { state, stepCount: 1, reply },
    },
  } as Message;
}

function renderRow(message: Message, attachments?: { loadAttachmentContent: (id: string) => Promise<Blob>; onOpenAttachment: () => void }): void {
  const client = new QueryClient();
  applyVersionedSidebarList(client, 'automations', 1, [{
    id: SIDEKICK, name: 'Incident triage', description: '', scope: 'you', status: 'active', updatedAt: '2026-11-08T09:00:00.000Z',
    appearance: { icon: 'bug', color: 'amber' },
  }]);
  // The question as the run's socket leaves it after \`elicitation_created\`
  // or a reconnect restoring \`openElicitations\`: an overlay, with no
  // canonical turn yet.
  client.setQueryData<TranscriptOverlay[]>(transcriptOverlaysQueryKey(SIDEKICK, RUN), [question]);
  render(<QueryClientProvider client={client}><MemoryRouter><SidekickRunRow message={message} {...attachments} /></MemoryRouter></QueryClientProvider>);
}

const question: TranscriptOverlay = {
  identity: { type: 'elicitation', elicitationId: 'elicitation-1' },
  provenance: { source: 'socket_event', eventType: 'elicitation_created', eventSequence: 3 },
  position: { afterTranscriptSequence: 0, eventSequence: 3 },
  message: {
    id: 'elicitation:elicitation-1',
    workstreamId: SIDEKICK,
    authorType: 'agent',
    messageType: 'elicitation',
    text: '',
    createdAt: '2026-11-08T10:00:00.000Z',
    elicitation: {
      id: 'elicitation-1',
      prompt: 'Which fruit, apple or pear?',
      responseType: 'single_select',
      options: [{ value: 'apple', label: 'Apple' }, { value: 'pear', label: 'Pear' }],
      status: 'open',
    },
  } as Message,
};

beforeEach(() => {
  answerElicitation.mockReset().mockResolvedValue(undefined);
  socketOpenedFor.mockReset();
});

describe('SidekickRunRow', () => {
  it('labels historical email runs as retired', () => {
    const message = runRow('failed', 'Earlier result');
    message.automationActivation!.trigger = 'inbound_email';
    renderRow(message);
    expect(screen.getByRole('article', { name: 'Incident triage run' })).toHaveTextContent('Email (retired)');
  });

  it("shows a waiting run's question on its row and answers that run", async () => {
    renderRow(runRow('needs_input'));
    const row = screen.getByRole('article', { name: 'Incident triage run' });
    expect(socketOpenedFor).toHaveBeenCalledWith(SIDEKICK, RUN);
    expect(within(row).getByText('Which fruit, apple or pear?')).toBeVisible();
    fireEvent.click(within(row).getByRole('radio', { name: /Pear/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(answerElicitation).toHaveBeenCalledWith('elicitation-1', 'pear', undefined));
    // Answered here, it closes at once, before the run's row moves on: no
    // second Submit can reach the room.
    expect(within(row).queryByText('Which fruit, apple or pear?')).toBeNull();
    expect(answerElicitation).toHaveBeenCalledTimes(1);
  });

  it('opens the question again when the room refuses the answer', async () => {
    answerElicitation.mockRejectedValue(new Error('elicitation_response_idempotency_conflict'));
    renderRow(runRow('needs_input'));
    const row = screen.getByRole('article', { name: 'Incident triage run' });
    fireEvent.click(within(row).getByRole('radio', { name: /Pear/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Submit' }));
    expect(await within(row).findByText('Which fruit, apple or pear?')).toBeVisible();
  });

  it('names a run started on request as such, and a failed run with its reason in its own colour', () => {
    renderRow(runRow('failed', 'The Slack connection was revoked.'));
    const row = screen.getByRole('article', { name: 'Incident triage run' });
    expect(row).toHaveAttribute('data-state', 'failed');
    expect(row.querySelector('.sidekick-run-row-summary')).toHaveTextContent('Run · On request · Failed · 1 step');
    expect(row.querySelector('.sidekick-run-row-preview')).toHaveTextContent('The Slack connection was revoked.');
    // The Sidekick's chosen mark (the bug it was given), not one derived from its id.
    expect(row.querySelector('.sidekick-run-row-glyph svg.lucide-bug')).not.toBeNull();
  });

  it('names the run by its number and leaves out the step count until its first step', () => {
    const starting = runRow('running');
    starting.automationActivation = { ...starting.automationActivation!, runNumber: 412, run: { state: 'pending', stepCount: 0, reply: null } };
    renderRow(starting);
    const row = screen.getByRole('article', { name: 'Incident triage run' });
    expect(row.querySelector('.sidekick-run-row-summary')).toHaveTextContent(/^Run 412 · On request · Starting$/);
  });

  it('keeps each fact of a narrow row on one line, wrapping only between them', () => {
    const unmount = mountAppStylesheet({ width: 390, height: 844 });
    try {
      const finished = runRow('running', 'Done.');
      finished.automationActivation = { ...finished.automationActivation!, runNumber: 6, run: { state: 'completed', stepCount: 6, reply: 'Done.' } };
      renderRow(finished);
      const row = screen.getByRole('article', { name: 'Incident triage run' });
      for (const fact of ['Run 6', 'On request', 'Done', '6 steps']) {
        expect(getComputedStyle(within(row).getByText(fact)).whiteSpace).toBe('nowrap');
      }
      expect(getComputedStyle(row.querySelector('.sidekick-run-row-summary')!).whiteSpace).not.toBe('nowrap');
      expect(getComputedStyle(row.querySelector('.sidekick-run-row-time')!).whiteSpace).toBe('nowrap');
    } finally {
      unmount();
    }
  });

  it('shows the files an app sent with the run and opens one', () => {
    const loadAttachmentContent = vi.fn(async () => new Blob(['%PDF'], { type: 'application/pdf' }));
    const onOpenAttachment = vi.fn();
    renderRow({ ...runRow('running'), attachments: [{
      id: '00000000-0000-7000-8000-0000000000cc', fileName: 'receipt.pdf', mimeType: 'application/pdf',
      sizeBytes: 2048, contentAvailable: true, createdAt: '2026-11-08T10:00:00.000Z',
    }] }, { loadAttachmentContent, onOpenAttachment });
    const row = screen.getByRole('article', { name: 'Incident triage run' });
    fireEvent.click(within(row).getByRole('button', { name: 'Preview receipt.pdf' }));
    expect(onOpenAttachment).toHaveBeenCalledWith(expect.objectContaining({ resourceId: '00000000-0000-7000-8000-0000000000cc', name: 'receipt.pdf' }));
  });

  it('opens no run conversation for a run that is not waiting', () => {
    renderRow(runRow('running'));
    expect(socketOpenedFor).not.toHaveBeenCalled();
    expect(screen.queryByText('Which fruit, apple or pear?')).toBeNull();
  });
});
