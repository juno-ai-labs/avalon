import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Tooltip from '@radix-ui/react-tooltip';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkstreamBoot } from '../lib/types';
import type * as UseWorkstreamSocketModule from '../lib/use-workstream-socket';

/*
 * An empty Canvas's templates as a person uses them: the real conversation
 * surface and composer with the Canvas's starters under it, down to the
 * conversation socket's `createMessage`. Only the socket and the REST reads
 * are doubles.
 */

const CANVAS = '00000000-0000-7000-8000-000000000c61';

const api = vi.hoisted(() => ({
  getWorkspace: vi.fn(async () => ({ id: 'w', name: 'Team', region: 'global', timezone: 'UTC', modelSelectorVisible: false, currentUser: { id: 'viewer', name: 'Viewer', email: 'viewer@example.test', timezone: 'UTC' } })),
  getWorkspaceMembers: vi.fn(async () => []),
  getConnections: vi.fn(async () => []),
  recordActivityEvents: vi.fn(async () => undefined),
  clientFeatureFlags: vi.fn(),
}));
const createMessage = vi.hoisted(() => vi.fn());
vi.mock('../lib/collaboration-session', () => ({
  useOptionalCollaborationSession: () => null,
  useCollaborationSession: () => ({ api, session: { user: { id: 'viewer', name: 'Viewer', email: 'viewer@example.test' }, workspace: { id: 'w', region: 'global', role: 'member' } } }),
  useShellCapabilities: () => ({ host: 'desktop', guest: false }),
}));
vi.mock('../lib/use-client-feature-flags', () => ({ useClientFeatureFlags: () => ({ data: {} }) }));
vi.mock('../lib/use-workstream-socket', async (importOriginal) => ({
  ...await importOriginal<typeof UseWorkstreamSocketModule>(),
  useWorkstreamSocket: () => ({
    activeCompaction: null, activeInferenceDelays: [], createMessage,
    requestSnapshot: vi.fn(), retryOpening: vi.fn(), loadTranscriptRange: vi.fn(async () => undefined),
    sendReady: true, state: 'connected', workspaceSocketState: 'connected',
  }),
}));
vi.mock('../lib/workspace-socket', () => ({
  useWorkspaceSocket: () => ({ presenceUserIdsByWorkstream: {} }),
  useOptionalWorkspaceSocket: () => null,
}));
vi.mock('../lib/use-file-attachments', () => ({
  useFileAttachments: () => ({
    addFiles: vi.fn(), attachments: [], consume: vi.fn(),
    leaseReady: vi.fn(async () => ({ leaseId: 'lease', attachments: [] })),
    commitLease: vi.fn(), restoreLease: vi.fn(), error: undefined, ready: [],
    removeAttachment: vi.fn(), retryAttachment: vi.fn(), uploading: false,
  }),
}));
vi.mock('../lib/use-transcript-follow', () => ({
  TRANSCRIPT_END_SLACK: 24,
  useTranscriptFollow: () => ({
    atEnd: true, isFollowing: () => true, onScroll: vi.fn(), onWheel: vi.fn(),
    release: vi.fn(), scrollTo: vi.fn(), scrollToEnd: vi.fn(),
  }),
}));

import { CanvasTemplateStarters } from '../components/canvas-template-picker';
import { ConversationSurface } from './conversation-surface';

function emptyCanvas(): WorkstreamBoot {
  return {
    id: CANVAS, title: 'Untitled Canvas', titleStatus: 'settled', harnessStatus: 'completed', scope: 'workspace',
    lastActivityAt: '2026-11-12T09:00:00.000Z', latestAttentionSequenceNumber: 0, readThroughSequenceNumber: 0,
    manualUnreadFromSequenceNumber: null, manualUnreadGeneration: 0, hasUnread: false, firstUnreadSequenceNumber: null,
    nextPendingWakeup: null, pinPosition: null, spaceIds: [], participantUserIds: [], participantExtraCount: 0,
    createdAt: '2026-11-12T09:00:00.000Z', participants: [], viewers: [], resources: [], connections: [],
    backgroundTasks: [], openElicitations: [],
    transcript: {
      snapshotId: '00000000-0000-7000-8000-000000000c69', snapshotThrough: 0, eventSequence: 0,
      snapshotAtUtc: '2026-11-12T09:00:00.000Z', unreadAnchorSequence: null, unreadReason: 'no_unread',
      ranges: [], activities: [], activeActivities: [], pluginRuns: [], activeTurns: [], pendingInputs: [],
    },
  } as WorkstreamBoot;
}

function renderCanvas(withStarters = true): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const conversation = emptyCanvas();
  queryClient.setQueryData(['workstream', CANVAS], conversation);
  queryClient.setQueryData(['ordered-transcript', CANVAS], conversation.transcript);
  render(<Tooltip.Provider><QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[`/canvases/${CANVAS}`]}>
      <ConversationSurface
        parentId={CANVAS}
        parentKind="canvas"
        renderStarters={withStarters ? ({ send, disabled }) => <CanvasTemplateStarters disabled={disabled} onStart={send} /> : undefined}
        substreamId="0"
      />
    </MemoryRouter>
  </QueryClientProvider></Tooltip.Provider>);
}

describe("an empty Canvas's templates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
    createMessage.mockResolvedValue({ turnId: 'turn', clientMessageId: 'message', createdAt: '2026-11-12T09:01:00.000Z', deliveryState: 'queued' });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('opens on Popular, one template from each category and naming it, with every category in view', async () => {
    renderCanvas();
    const starters = await screen.findByRole('region', { name: 'Start from a template' });
    const groups = within(starters).getByRole('group', { name: 'Template group' });
    expect(within(groups).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['Popular', 'Family', 'Home', 'Food', 'Money', 'Shopping', 'Travel', 'Health', 'Learning', 'Fun', 'Work']);
    expect(within(groups).getByRole('button', { name: 'Popular', pressed: true })).toBeInTheDocument();
    // By part, not `textContent`: a company mark's SVG carries its name as a `<title>`.
    const parts = (card: HTMLElement) => ['title', 'description', 'category']
      .map((part) => card.querySelector(`.canvas-template-${part}`)?.textContent).join('');
    expect(within(starters).getAllByRole('listitem').map(parts)).toEqual([
      'Chore chartShare out chores, tick them off and let kids earn points or pocket money.Family',
      'Renovation plannerPlan a home project together: jobs, quotes, costs and the decisions still open.Home',
      'Shared grocery listAdd groceries together and see them grouped by store section.Food',
      'Couple’s budgetRun one budget for two: shared costs, your own spending and who paid what.Money',
      'Group giftPool money for one present: pick it together and see who has chipped in.Shopping',
      'Group trip plannerSettle dates, collect ideas and split costs for a trip with friends.Travel',
      'Fitness challengeSet a challenge with friends or family, log your days and see who is ahead.Health',
      'Study groupSplit the topics, share notes and quiz each other before the exam.Learning',
      'WatchlistKeep a shared list of films and shows to watch, and what you thought of them.Fun',
      'Order boardTurn order emails into a board of what is new, quoted, confirmed and shipped.Work',
    ]);

    fireEvent.click(within(groups).getByRole('button', { name: 'Family' }));
    expect(within(starters).getAllByRole('listitem').map((card) => card.querySelector('.canvas-template-title')?.textContent))
      .toEqual(['Chore chart', 'Carpool rota', 'School notifications and calendar', 'Family calendar feed']);
  });

  it('marks a card with the connectors it works best with, then with two people when it is made for more than one', async () => {
    renderCanvas();
    const starters = await screen.findByRole('region', { name: 'Start from a template' });
    const marks = (name: RegExp) => [...within(starters).getByRole('button', { name }).querySelectorAll('.canvas-template-marks > [role=img]')]
      .map((mark) => mark.getAttribute('title'));
    expect(marks(/^Chore chart/u)).toEqual(['Best with others']);
    expect(marks(/^Order board/u)).toEqual(['Works with Google Mail and Calendar']);
    // Under Popular a card's last row names its category beside its marks.
    expect(within(starters).getByRole('button', { name: /^Fitness challenge/u }).querySelector('.canvas-template-footer')).toHaveTextContent('Health');

    fireEvent.click(within(starters).getByRole('button', { name: 'Family' }));
    expect(marks(/^Family calendar feed/u)).toEqual(['Works with Google Mail and Calendar', 'Best with others']);
    // Outside Popular a card names no category, so one with no marks has no last row at all.
    fireEvent.click(within(starters).getByRole('button', { name: 'Health' }));
    expect(marks(/^Habit tracker/u)).toEqual([]);
    expect(within(starters).getByRole('button', { name: /^Habit tracker/u }).querySelector('.canvas-template-footer')).toBeNull();
    expect(marks(/^Fitness challenge/u)).toEqual(['Best with others']);
  });

  it("sends a picked template's prompt as the Chat's first message, and puts the templates away", async () => {
    renderCanvas();
    const starters = await screen.findByRole('region', { name: 'Start from a template' });
    // Popular shows each group's first template; this one is its group's second.
    fireEvent.click(within(starters).getByRole('button', { name: 'Work' }));
    fireEvent.click(within(starters).getByRole('button', { name: /^Recruiting market map/u }));

    await waitFor(() => expect(createMessage).toHaveBeenCalledTimes(1));
    expect(createMessage.mock.calls[0]![0]).toMatchObject({
      text: expect.stringMatching(/^Build a recruiting market map in this Canvas\. Ask me these two questions/u),
      mentions: [],
    });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Start from a template' })).toBeNull());
    expect(screen.queryByText('Ready to begin')).toBeNull();
  });

  it('offers none where the host gives none', async () => {
    renderCanvas(false);
    expect(await screen.findByText('Ready to begin')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Start from a template' })).toBeNull();
  });
});
