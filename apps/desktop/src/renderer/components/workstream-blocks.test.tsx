import { MemoryRouter } from 'react-router-dom';
import { ConversationConnectionContext } from './conversation-connection';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '../lib/api';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageExportRequest, MessageExportResult } from '../../common/message-export';
import { CollaborationSessionProvider } from '../lib/collaboration-session';
import { isUnrecognizedConnectorConnectionCard } from '../lib/connector-connection-card';
import { MemberPresentationContext } from '../lib/member-presentation';
import { groupPluginToolMessages, withoutAgentWork } from '../lib/transcript';
import { EmailMentionContext, emailMentionDirectory } from '../lib/workspace-invitees';
import { SidekickMentionContext, sidekickMentionDirectory } from '../lib/sidekick-mentions';
import * as connectorMentions from './connector-mentions';
import type { ElicitationData, Message } from '../lib/types';
import { normalizeElicitation } from '../lib/elicitation';
import { ElicitationSchema } from '@rally/contracts';
import { applyTheme } from '../lib/theme';
import {
  createConnectorMentionToken,
  ElicitationPanel,
  MarkdownBody,
  MessageActions,
  MessageBlock,
  splitStreamingMarkdown,
  withConnectorMentionLinks,
} from './workstream-blocks';
import { SpeechPlaybackProvider, type SpeechApi, type SpeechPlayer } from './speech-playback';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const copyText = vi.hoisted(() => vi.fn());
const exportMessage = vi.hoisted(() => vi.fn<(request: MessageExportRequest) => Promise<MessageExportResult>>(
  async () => ({ saved: true }),
));
const desktopServicesAvailable = vi.hoisted(() => vi.fn(() => true));
const reportTelemetryProductIntent = vi.hoisted(() => vi.fn(async () => undefined));
const setWindowTheme = vi.hoisted(() => vi.fn(async () => undefined));
const getRuntimeConfig = vi.hoisted(() => vi.fn(async () => ({ platform: 'darwin' })));
const showDefinitionForSelection = vi.hoisted(() => vi.fn(async () => undefined));
const shareText = vi.hoisted(() => vi.fn(async () => undefined));
const initializeMermaid = vi.hoisted(() => vi.fn());
const mermaidRender = vi.hoisted(() => vi.fn());
const getMermaidDiagram = vi.hoisted(() => vi.fn(async () => ({ db: {} })));
const getMermaidConfig = vi.hoisted(() => vi.fn(() => ({ maxTextSize: 50_000 })));
const readMermaidThemeConfig = vi.hoisted(() => vi.fn(
  () => ({
    fontFamily: 'token-font',
    fontSize: 13,
    themeCSS: 'token-derived-theme',
    themeVariables: { primaryColor: 'token' },
  }),
));
const optionalAppSession = vi.hoisted(() => vi.fn<() => { api: { getFavicon: ReturnType<typeof vi.fn> } } | null>(() => null));

vi.mock('../lib/platform', () => ({
  desktopBridge: () => ({
    copyText,
    exportMessage,
    reportTelemetryProductIntent,
    setWindowTheme,
    getRuntimeConfig,
    showDefinitionForSelection,
    shareText,
    getUpdateStatus: async () => ({ kind: 'idle' }),
    onUpdateStatusChanged: () => () => undefined,
  }),
  desktopRuntimeConfig: getRuntimeConfig,
  desktopServicesAvailable,
}));
// The card owns its add and is tested with it; here it stands for itself and answers as its press would.
vi.mock('./member-add-card', () => ({
  MemberAddCard: ({ onAdded }: { onAdded: () => void }) => <button onClick={onAdded} type="button">Add card</button>,
}));
vi.mock('../lib/favicon-api', () => ({ useFaviconApi: () => optionalAppSession()?.api ?? null }));
vi.mock('thinking-orbs', () => ({
  ThinkingOrb: ({ paused = false, size, state }: { paused?: boolean; size: number; state: string }) => (
    <span data-paused={String(paused)} data-size={size} data-state={state} data-testid="thinking-orb" />
  ),
}));
vi.mock('mermaid', () => ({
  default: {
    initialize: initializeMermaid,
    mermaidAPI: { getConfig: getMermaidConfig, getDiagramFromText: getMermaidDiagram },
    render: mermaidRender,
  },
}));
vi.mock('./markdown-mermaid-theme', () => ({
  readMermaidThemeConfig,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  optionalAppSession.mockReturnValue(null);
});

const baseMessage: Message = {
  id: 'message-human',
  workstreamId: 'workstream-one',
  sequenceNumber: 1,
  authorType: 'human',
  author: { id: 'user-adam', name: 'Adam', email: 'adam@example.com', timezone: 'America/Los_Angeles' },
  messageType: 'text',
  text: 'Please investigate this.',
  createdAt: '2026-07-31T19:20:00.000Z',
};

const actions = {
  onAnswerElicitation: vi.fn(async () => undefined),
};

describe('MessageBlock model timing', () => {
  it('keeps the tool row for a known connector when its local provider cannot offer a card', () => {
    vi.spyOn(connectorMentions, 'connectorConnectionCardProvider').mockReturnValue(null);
    const message: Message = { ...baseMessage, authorType: 'agent', author: undefined,
      messageType: 'tool_event', toolEvent: { id: 'known-card', name: 'show_connector_connection',
        status: 'completed', input: { connectorId: 'slack', scope: 'personal' } } };
    render(<MessageBlock {...actions} message={message} connectorConnectionCards />);
    expect(screen.getByText('show_connector_connection')).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Connector update required' })).not.toBeInTheDocument();
  });

  it('keeps a future connector actionable with agent work hidden and renders the update card', () => {
    const message: Message = { ...baseMessage, authorType: 'agent', author: undefined,
      messageType: 'tool_event', toolEvent: { id: 'future-card', name: 'show_connector_connection',
        status: 'completed', input: { connectorId: 'future-crm', scope: 'personal' } } };
    const messages = groupPluginToolMessages(withoutAgentWork([message], isUnrecognizedConnectorConnectionCard));
    expect(messages.map((row) => row.id)).toEqual(['message-human']);
    const connectorSetup = { pendingConnectorOAuth: null, setPendingConnectorOAuth: vi.fn(),
      resourceAuthorizationAttempts: {}, setResourceAuthorizationAttempt: vi.fn(), openExternal: vi.fn(async () => undefined) };
    render(<CollaborationSessionProvider api={null} session={null} connectorSetup={connectorSetup}><QueryClientProvider client={new QueryClient()}>
      <MessageBlock {...actions} message={messages[0]!} connectorConnectionCards />
    </QueryClientProvider></CollaborationSessionProvider>);
    expect(screen.getByRole('article', { name: 'Connector update required' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update Rally' })).toBeInTheDocument();
    expect(screen.queryByText('show_connector_connection')).not.toBeInTheDocument();
  });

  it('draws a completed ask for a Sidekick source as its card in the main feed, read live, and as a tool row elsewhere', async () => {
    const SIDEKICK = '00000000-0000-7000-8000-0000000000d1';
    const REQUEST = '00000000-0000-7000-8000-0000000000e1';
    const MAYA = '00000000-0000-7000-8000-0000000000a3';
    const message: Message = { ...baseMessage, id: 'ask', authorType: 'agent', author: undefined, messageType: 'tool_event',
      toolEvent: { id: 'ask', name: 'sidekick_request_source', wireName: 'sidekick_request_source', status: 'completed',
        output: { sidekickId: SIDEKICK, requests: [{ requestId: REQUEST }] } } };
    const readSidekickSourceRequests = vi.fn<(requestIds: readonly string[]) => Promise<unknown[]>>(async () => [{
      requestId: REQUEST, sidekickId: SIDEKICK, sidekickName: 'Deals', person: { userId: MAYA, displayName: 'Maya' },
      connectorType: 'google', eventTypes: ['email.received'], condition: null, state: 'declined', requestedByName: 'Adam',
      yours: false, createdAt: 1, decidedAt: 2,
    }]);
    const mount = (cards: boolean) => render(
      <CollaborationSessionProvider api={{ readSidekickSourceRequests } as never} session={{ user: { id: 'user-adam' } } as never}>
        <QueryClientProvider client={new QueryClient()}>
          <MessageBlock {...actions} message={message} {...(cards ? { connectorConnectionCards: true } : {})} />
        </QueryClientProvider>
      </CollaborationSessionProvider>,
    );
    const feed = mount(true);
    const card = await screen.findByRole('article', { name: 'Source request for Deals' });
    expect(readSidekickSourceRequests.mock.calls.map(([ids]) => ids)).toEqual([[REQUEST]]);
    expect(within(card).getByRole('button', { name: 'Decline Maya’s Gmail for Deals' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('sidekick_request_source')).not.toBeInTheDocument();
    feed.unmount();
    // A host that did not opt in gets no control people can press.
    mount(false);
    expect(screen.getByText('sidekick_request_source')).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /Source request/u })).not.toBeInTheDocument();
  });

  it("draws a Sidekick wizard's question posted into a Canvas's Chat, read from the Sidekick and answered there", async () => {
    const SIDEKICK = '00000000-0000-7000-8000-0000000000d1';
    const QUESTION = '00000000-0000-7000-8000-0000000000f1';
    const message: Message = { ...baseMessage, id: 'question-post', authorType: 'system', author: undefined,
      messageType: 'automation_activation', text: 'Pilot CRM sync asks: Which Alex?',
      automationActivation: { automationId: SIDEKICK, automationName: 'Pilot CRM sync', question: { elicitationId: QUESTION } } };
    let status: 'open' | 'answered' = 'open';
    const readSidekickQuestion = vi.fn(async () => ({ id: QUESTION, prompt: 'Which Alex?', responseType: 'radio' as const, status,
      options: [{ value: 'work', label: 'Work' }, { value: 'personal', label: 'Personal' }], minimumSelections: 1, maximumSelections: 1,
      ...(status === 'answered' ? { answer: 'work' } : {}) }));
    const answerSidekickQuestion = vi.fn(async () => { status = 'answered'; });
    render(
      <CollaborationSessionProvider api={{ readSidekickQuestion, answerSidekickQuestion } as never} session={{ user: { id: 'user-adam' } } as never}>
        <QueryClientProvider client={new QueryClient()}>
          <MessageBlock {...actions} message={message} />
        </QueryClientProvider>
      </CollaborationSessionProvider>,
    );
    await screen.findByText('Which Alex?');
    // The panel says what the post's text says; the text is for the Chat's agent.
    expect(screen.queryByText('Pilot CRM sync asks: Which Alex?')).not.toBeInTheDocument();
    expect(readSidekickQuestion).toHaveBeenCalledWith(SIDEKICK, QUESTION, expect.anything());
    fireEvent.click(screen.getByText('Work'));
    fireEvent.click(screen.getByRole('button', { name: /Submit/u }));
    await waitFor(() => expect(answerSidekickQuestion).toHaveBeenCalledWith(SIDEKICK, QUESTION, 'work', undefined));
    // Read again once answered, so the card shows the answer the Sidekick holds.
    expect(await screen.findByLabelText('Elicitation response')).toHaveTextContent('Work');
  });

  it("shows a wizard question's post text to someone in the Canvas who does not manage the Sidekick", async () => {
    const message: Message = { ...baseMessage, id: 'question-post', authorType: 'system', author: undefined,
      messageType: 'automation_activation', text: 'Which Alex?',
      automationActivation: { automationId: '00000000-0000-7000-8000-0000000000d1', automationName: 'Pilot CRM sync',
        question: { elicitationId: '00000000-0000-7000-8000-0000000000f1' } } };
    const readSidekickQuestion = vi.fn(async () => {
      throw new ApiError('Only the people who manage this Sidekick can answer its questions', 403, 'sidekick_edit_requires_manager');
    });
    render(
      <CollaborationSessionProvider api={{ readSidekickQuestion } as never} session={{ user: { id: 'user-maya' } } as never}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MessageBlock {...actions} message={message} />
        </QueryClientProvider>
      </CollaborationSessionProvider>,
    );
    await waitFor(() => expect(readSidekickQuestion).toHaveBeenCalled());
    expect(await screen.findByText('Which Alex?')).toBeInTheDocument();
    expect(screen.queryByText('The question could not be loaded')).not.toBeInTheDocument();
  });

  it('live-counts an active provider stream and settles its wording when complete', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-05T12:00:00.000Z'));
    const activeMessage: Message = {
      ...baseMessage,
      id: 'thought-one',
      authorType: 'agent',
      author: undefined,
      messageType: 'thought',
      thoughtEvent: { status: 'started', durationMs: 82_000, startedAt: Date.now() },
    };
    const { container, rerender } = render(<MessageBlock {...actions} message={activeMessage} />);

    expect(screen.getByText('Working for 1m 22s')).toBeInTheDocument();
    expect(container.querySelector('.agent-work-timing')).toHaveClass('agent-work-timing-active');
    expect(screen.getByTestId('thinking-orb')).toHaveAttribute('data-state', 'solving');
    expect(screen.getByTestId('thinking-orb')).toHaveAttribute('data-size', '20');
    expect(screen.getByTestId('thinking-orb')).toHaveAttribute('data-paused', 'false');

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByText('Working for 1m 23s')).toBeInTheDocument();

    rerender(
      <MessageBlock
        {...actions}
        message={{
          ...activeMessage,
          thoughtEvent: { status: 'completed', durationMs: 83_000 },
        }}
      />,
    );
    expect(screen.getByText('Worked for 1m 23s')).toBeInTheDocument();
    expect(container.querySelector('.agent-work-timing')).not.toHaveClass('agent-work-timing-active');
    expect(screen.getByTestId('thinking-orb')).toHaveAttribute('data-paused', 'true');
  });

  it('marks a thinking row with the brain rather than the orb, and pulses it while it runs', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-05T12:00:00.000Z'));
    const thinkingRow = (status: 'started' | 'completed'): Message => ({
      ...baseMessage,
      id: 'thought-thinking',
      authorType: 'agent',
      author: undefined,
      messageType: 'thought',
      thoughtEvent: {
        status,
        durationMs: 50_000,
        activeVerb: 'thinking',
        completedVerb: 'thought',
        // A running row is a status *and* a start: `AgentWorkTiming` parks a
        // row that claims to be going and reports no start, so without this
        // the assertion below would be made in the one state the test's own
        // name says it is not testing.
        ...(status === 'started' ? { startedAt: Date.now() } : {}),
      },
    });
    const { container, rerender } = render(<MessageBlock {...actions} message={thinkingRow('started')} />);

    expect(screen.getByText('Thinking for 50s')).toBeVisible();
    expect(container.querySelector('.agent-work-timing')).toHaveClass('agent-work-timing-active');
    // The mark replaces the spinner rather than joining it.
    expect(screen.queryByTestId('thinking-orb')).toBeNull();
    expect(container.querySelector('.plugin-face .tabler-icon-brain')).not.toBeNull();
    expect(container.querySelector('.plugin-face')).toHaveClass('plugin-face-active');

    rerender(<MessageBlock {...actions} message={thinkingRow('completed')} />);
    expect(screen.getByText('Thought for 50s')).toBeVisible();
    expect(container.querySelector('.agent-work-timing')).not.toHaveClass('agent-work-timing-active');
    // The mark is a mark, not a spinner: it stays once the row settles, and
    // only its pulse stops.
    expect(container.querySelector('.plugin-face .tabler-icon-brain')).not.toBeNull();
    expect(container.querySelector('.plugin-face')).not.toHaveClass('plugin-face-active');
    expect(screen.queryByTestId('thinking-orb')).toBeNull();
  });
});

const singleSelectElicitation: ElicitationData = {
  id: 'elicitation-single',
  prompt: 'What should Rally do with these attachments?',
  responseType: 'single_select',
  options: [
    { value: 'compare', label: 'Compare offer vs. RSPA', description: 'Diff the two agreements and flag mismatches.' },
    { value: 'review', label: 'Review the draft offer', description: 'Flag risks and internal inconsistencies.' },
  ],
  minimumSelections: 1,
  maximumSelections: 1,
  status: 'open',
};

describe('ElicitationPanel', () => {
  it('opens and closes a cancelled question without answer controls', () => {
    const onAnswer = vi.fn();
    render(<ElicitationPanel
      elicitation={{ ...singleSelectElicitation, status: 'cancelled', answer: null }}
      onAnswer={onAnswer}
    />);
    expect(screen.getByText('Question cancelled')).toBeVisible();
    expect(screen.getByText(singleSelectElicitation.prompt)).not.toBeVisible();
    expect(screen.getByText('No answer was recorded.')).not.toBeVisible();
    expect(screen.queryByRole('button', { name: 'Submit' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Question cancelled'));
    expect(screen.getByText(singleSelectElicitation.prompt)).toBeVisible();
    expect(screen.getByText('No answer was recorded.')).toBeVisible();
    fireEvent.click(screen.getByText('Question cancelled'));
    expect(screen.getByText(singleSelectElicitation.prompt)).not.toBeVisible();
    expect(onAnswer).not.toHaveBeenCalled();
  });
  it('preserves cancelled-question disclosure across row remounts without opening another question', () => {
    // Exercise the MessageBlock boundary used by the virtualized feed. The
    // feed stays mounted while its rows leave and re-enter the visible window.
    function Feed({ visible, elicitationId = singleSelectElicitation.id }: { visible: boolean; elicitationId?: string }) {
      const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
      return visible ? <MessageBlock
        {...actions}
        message={{ ...baseMessage, messageType: 'elicitation', elicitation: {
          ...singleSelectElicitation, id: elicitationId, status: 'cancelled', answer: null,
        } }}
        rowDisclosure={{ expanded, onToggle: (id) => setExpanded((current) => {
          const next = new Set(current);
          if (!next.delete(id)) next.add(id);
          return next;
        }) }}
      /> : null;
    }
    const { rerender } = render(<Feed visible />);
    fireEvent.click(screen.getByText('Question cancelled'));
    expect(screen.getByText(singleSelectElicitation.prompt)).toBeVisible();
    rerender(<Feed visible={false} />);
    rerender(<Feed visible />);
    expect(screen.getByText(singleSelectElicitation.prompt)).toBeVisible();
    rerender(<Feed visible elicitationId="another-question" />);
    expect(screen.getByText(singleSelectElicitation.prompt)).not.toBeVisible();
    rerender(<Feed visible />);
    expect(screen.getByText(singleSelectElicitation.prompt)).toBeVisible();
    fireEvent.click(screen.getByText('Question cancelled'));
    rerender(<Feed visible={false} />);
    rerender(<Feed visible />);
    expect(screen.getByText(singleSelectElicitation.prompt)).not.toBeVisible();
  });
  it('answers a question adding someone only from its card: Added is not a choice, Not now is', async () => {
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<ElicitationPanel
      elicitation={{ id: 'add-nancy', prompt: 'Add Nancy as a member?', responseType: 'radio', status: 'open',
        options: [{ value: 'added', label: 'Added' }, { value: 'declined', label: 'Not now' }],
        minimumSelections: 1, maximumSelections: 1, allowOther: false, allowSkip: false,
        member: { email: 'nancy@example.com', name: 'Nancy' } }}
      onAnswer={answer}
    />);
    expect(screen.queryByRole('radio', { name: /Added/u })).toBeNull();
    expect(screen.getByRole('radio', { name: /Not now/u })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith('added'));
  });

  it('keeps answer and skip diagnostics out of the response control', async () => {
    const answerDiagnostic = 'provider answer failure: request=private';
    const answer = vi.fn().mockRejectedValueOnce(new Error(answerDiagnostic));
    const { unmount } = render(<ElicitationPanel elicitation={singleSelectElicitation} onAnswer={answer} />);
    fireEvent.click(screen.getByRole('radio', { name: /Compare offer/u }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Your response couldn’t be saved. Try again.')).toBeVisible();
    expect(screen.queryByText(answerDiagnostic)).not.toBeInTheDocument();
    unmount();

    const skipDiagnostic = 'router skip failure: route missing';
    render(<ElicitationPanel elicitation={singleSelectElicitation} onAnswer={vi.fn().mockRejectedValueOnce(new Error(skipDiagnostic))} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(await screen.findByText('This question couldn’t be skipped. Try again.')).toBeVisible();
    expect(screen.queryByText(skipDiagnostic)).not.toBeInTheDocument();
  });

  it('offers only the options and no Skip when the question allows neither, as the connection question does', () => {
    // The wire question as the server sends a connection question, through the
    // same normalization a transcript block takes.
    const wire = ElicitationSchema.parse({
      id: '01960000-0000-7000-8000-0000000000e1', workstreamId: '01960000-0000-7000-8000-0000000000e2',
      harnessRunId: '01960000-0000-7000-8000-0000000000e3', prompt: 'Approve the export?', responseType: 'radio',
      options: [
        { value: 'continue', label: 'Continue', description: null },
        { value: 'decline', label: 'Decline', description: null },
      ],
      minimumSelections: 1, maximumSelections: 1, targetUserId: null, status: 'open', answer: null,
      answeredByUserId: null, createdAt: '2026-11-08T10:00:00.000Z', answeredAt: null,
      allowOther: false, allowSkip: false,
    });
    const { unmount } = render(<ElicitationPanel elicitation={normalizeElicitation(wire)} onAnswer={vi.fn(async () => undefined)} />);
    expect(screen.getAllByRole('radio').map((radio) => radio.closest('label')?.textContent)).toEqual(['ContinueA', 'DeclineB']);
    expect(screen.queryByRole('radio', { name: 'Other' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Submit/u })).toBeVisible();
    unmount();

    // A question that says nothing keeps both, as every other question does.
    render(<ElicitationPanel elicitation={singleSelectElicitation} onAnswer={vi.fn(async () => undefined)} />);
    expect(screen.getByRole('radio', { name: 'Other' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeVisible();
  });

  it('repairs TeX in the question and in the option labels beside it', () => {
    // The options come from the same model call as the question: a repaired
    // heading above an unrepaired option reads as a bug in the repair itself.
    const elicitation: ElicitationData = {
      ...singleSelectElicitation,
      prompt: 'Move Backlog $\\rightarrow$ Review now?',
      options: [
        { value: 'yes', label: 'Backlog $\\rightarrow$ Review', description: 'Runs the checks $\\times$ two, and costs $50.' },
        { value: 'no', label: 'Hold', description: 'Wait for sign-off.' },
      ],
    };

    render(<ElicitationPanel elicitation={elicitation} onAnswer={vi.fn(async () => undefined)} />);

    expect(screen.getByText('Move Backlog → Review now?')).toBeInTheDocument();
    expect(screen.getByText('Backlog → Review')).toBeInTheDocument();
    expect(screen.getByText('Runs the checks × two, and costs $50.')).toBeInTheDocument();
  });

  it('submits a numbered single selection with the keyboard shortcut', async () => {
    const onAnswer = vi.fn(async () => undefined);
    const { container } = render(<ElicitationPanel elicitation={singleSelectElicitation} onAnswer={onAnswer} />);

    expect(screen.getByRole('button', { name: /Submit/u })).toBeDisabled();
    fireEvent.keyDown(container.querySelector('.elicitation-panel')!, { key: '1' });
    expect(screen.getByRole('radio', { name: /Compare offer vs\. RSPA/u })).toBeChecked();
    expect(screen.getByRole('button', { name: /Submit/u })).toBeEnabled();

    fireEvent.keyDown(container.querySelector('.elicitation-panel')!, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith('compare', undefined));
  });

  it('does not answer on a Cmd+Enter that is only committing an IME composition', async () => {
    const onAnswer = vi.fn(async () => undefined);
    render(
      <ElicitationPanel
        elicitation={{
          ...singleSelectElicitation,
          id: 'elicitation-text',
          responseType: 'text',
          options: undefined,
        }}
        onAnswer={onAnswer}
      />,
    );

    const response = screen.getByRole('textbox', { name: 'Response' });
    fireEvent.change(response, { target: { value: 'nihao' } });

    // A chord carries the composition flag like any other key, and this answer
    // is what resumes a paused run: submitting here sends the pre-conversion
    // reading in place of the characters the person was typing.
    fireEvent.keyDown(response, { key: 'Enter', metaKey: true, isComposing: true });
    fireEvent.keyDown(response, { key: 'Enter', ctrlKey: true, keyCode: 229 });
    expect(onAnswer).not.toHaveBeenCalled();

    fireEvent.keyDown(response, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith('nihao', undefined));
  });

  it('combines checked options with an inline custom response', async () => {
    const onAnswer = vi.fn(async () => undefined);
    render(
      <ElicitationPanel
        elicitation={{
          ...singleSelectElicitation,
          id: 'elicitation-multi',
          responseType: 'multi_select',
          maximumSelections: 3,
        }}
        onAnswer={onAnswer}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: /Compare offer vs\. RSPA/u }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Other response' }), { target: { value: 'Summarize the payment terms' } });
    expect(screen.getByRole('checkbox', { name: 'Other' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Other' }).closest('.elicitation-option')!);
    expect(screen.getByRole('checkbox', { name: 'Other' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Other' }).closest('.elicitation-option')!);
    fireEvent.click(screen.getByRole('button', { name: /Submit/u }));

    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(
      ['compare', 'Summarize the payment terms'],
      'Summarize the payment terms',
    ));
  });

  it('resumes explicitly when the person skips the question', async () => {
    const onAnswer = vi.fn(async () => undefined);
    render(<ElicitationPanel elicitation={singleSelectElicitation} onAnswer={onAnswer} />);

    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));

    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(null));
  });

  it('collapses into the compact input bar and reopens without resolving the question', () => {
    const onAnswer = vi.fn(async () => undefined);
    render(<ElicitationPanel elicitation={singleSelectElicitation} onAnswer={onAnswer} />);

    expect(screen.queryByRole('button', { name: 'Dismiss question' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse question' }));
    expect(screen.queryByRole('button', { name: /Submit/u })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Rally needs input/u }));

    expect(screen.getByRole('button', { name: /Submit/u })).toBeInTheDocument();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('shows only a custom answer after submission', () => {
    render(
      <ElicitationPanel
        elicitation={{
          ...singleSelectElicitation,
          prompt: 'Choose one: compare, review, or something else?',
          status: 'answered',
          answer: 'Summarize the payment terms',
        }}
        onAnswer={vi.fn(async () => undefined)}
      />,
    );

    expect(screen.getByLabelText('Elicitation response')).toHaveTextContent('Summarize the payment terms');
    expect(screen.queryByText('Choose one: compare, review, or something else?')).not.toBeInTheDocument();
    expect(screen.queryByText('Compare offer vs. RSPA')).not.toBeInTheDocument();
    expect(screen.queryByText('Review the draft offer')).not.toBeInTheDocument();
    expect(screen.queryByText('Other')).not.toBeInTheDocument();
  });

  it('shows only the selected option label after submission', () => {
    render(
      <ElicitationPanel
        elicitation={{ ...singleSelectElicitation, status: 'answered', answer: 'compare' }}
        onAnswer={vi.fn(async () => undefined)}
      />,
    );

    expect(screen.getByLabelText('Elicitation response')).toHaveTextContent('Compare offer vs. RSPA');
    expect(screen.queryByText(singleSelectElicitation.prompt)).not.toBeInTheDocument();
    expect(screen.queryByText('Review the draft offer')).not.toBeInTheDocument();
  });
});

describe('MessageBlock human identity', () => {
  it('repaints existing turns from live profiles while keeping each sender independent', () => {
    const profile = { displayName: 'Alex Rivera', initials: 'AR', color: 'violet' as const, avatar: 'circle' as const, revision: 1 };
    const coworker = { ...baseMessage, id: 'coworker-message', author: { ...baseMessage.author!, id: 'user-sam', name: 'Sam' } };
    const rows = <><MessageBlock {...actions} currentUserId="user-adam" message={baseMessage} /><MessageBlock {...actions} currentUserId="user-adam" message={coworker} /></>;
    const view = render(<MemberPresentationContext.Provider value={new Map([['user-adam', profile]])}>{rows}</MemberPresentationContext.Provider>);
    const own = screen.getByLabelText('Message from Alex Rivera');
    const other = screen.getByLabelText('Message from Sam');
    const otherAccent = other.style.getPropertyValue('--person-accent');
    expect(own).toHaveAttribute('data-profile-color', 'violet');
    expect(own.style.getPropertyValue('--person-dot')).toBe('var(--av-sys-color-project-violet)');
    // The bubble is the hue's pastel pair, so a repaint moves both its fill and its ink.
    expect(own.style.getPropertyValue('--av-cmp-bubble-human-background')).toBe('var(--av-sys-color-project-tint-violet)');
    expect(own.style.getPropertyValue('--av-cmp-bubble-human-foreground')).toBe('var(--av-sys-color-project-ink-violet)');
    view.rerender(<MemberPresentationContext.Provider value={new Map([['user-adam', { ...profile, color: 'lime', revision: 2 }]])}>{rows}</MemberPresentationContext.Provider>);
    expect(screen.getByLabelText('Message from Alex Rivera')).toBe(own);
    expect(own.style.getPropertyValue('--person-dot')).toBe('var(--av-sys-color-project-lime)');
    expect(own.style.getPropertyValue('--av-cmp-bubble-human-foreground')).toBe('var(--av-sys-color-project-ink-lime)');
    expect(other.style.getPropertyValue('--person-accent')).toBe(otherAccent);
    expect(other).not.toHaveAttribute('data-profile-color');
  });

  it('uses the current user profile for an optimistic answered question', () => {
    const profile = { displayName: 'Alex Rivera', initials: 'AR', color: 'rose' as const, avatar: 'circle' as const, revision: 1 };
    const message: Message = { ...baseMessage, authorType: 'agent', author: undefined, messageType: 'elicitation', text: '', elicitation: { ...singleSelectElicitation, status: 'answered', answer: 'compare' } };
    render(<MemberPresentationContext.Provider value={new Map([['user-adam', profile]])}><MessageBlock {...actions} currentUserId="user-adam" message={message} /></MemberPresentationContext.Provider>);
    const row = screen.getByLabelText('Your elicitation response');
    expect(row).toHaveAttribute('data-profile-color', 'rose');
    expect(row.style.getPropertyValue('--person-dot')).toBe('var(--av-sys-color-project-rose)');
    expect(row.querySelector('.message-author')).toHaveTextContent('Alex Rivera');
  });

  it('renders a completed elicitation as a right-side human response', () => {
    const elicitationMessage: Message = {
      ...baseMessage,
      id: 'message-elicitation-answer',
      authorType: 'human',
      author: { id: 'user-adam', name: 'Adam', email: 'adam@example.com', timezone: 'UTC' },
      messageType: 'elicitation',
      text: '',
      elicitation: { ...singleSelectElicitation, status: 'answered', answer: 'compare' },
    };

    render(<MessageBlock {...actions} currentUserId="user-adam" message={elicitationMessage} />);

    const response = screen.getByLabelText('Your elicitation response');
    expect(response).toHaveClass('human-message', 'elicitation-response-message');
    expect(response).not.toHaveClass('transcript-event');
    // An answer is a turn, and every turn says who and when — the reader's own
    // answer included.
    expect(response.querySelector('.message-author')).toHaveTextContent('Adam');
    expect(response.querySelector('time')).toBeInTheDocument();
    // The reader's own answer, like their own turn, carries no avatar and no dot.
    expect(response.querySelector('.message-author-avatar, .message-author-dot')).toBeNull();
    // And it carries the accent its dot is drawn with. The dot's background
    // resolves through `--person-accent`; a row that does not state it paints a
    // transparent dot, which is half a byline.
    expect(response.style.getPropertyValue('--person-accent')).not.toBe('');
    expect(screen.getByLabelText('Elicitation response')).toHaveClass('human-message-bubble');
    expect(screen.getByLabelText('Elicitation response')).toHaveTextContent('Compare offer vs. RSPA');
  });

  it('names the reader on their own answer before the canonical turn lands', () => {
    // Answering marks the assistant's question turn answered where it stands,
    // so for that window the row is the reader's own answer carried on a turn
    // with no author record. Falling through to the anonymous label there put
    // "Workspace member" on a row this same branch labels as the reader's.
    const optimistic: Message = {
      ...baseMessage,
      id: 'message-optimistic-elicitation-answer',
      authorType: 'agent',
      author: undefined,
      messageType: 'elicitation',
      text: '',
      elicitation: { ...singleSelectElicitation, status: 'answered', answer: 'compare' },
    };

    render(
      <MessageBlock
        {...actions}
        currentUserId="user-adam"
        currentUserName="Adam"
        message={optimistic}
      />,
    );

    const response = screen.getByLabelText('Your elicitation response');
    expect(response.querySelector('.message-author')).toHaveTextContent('Adam');
    expect(screen.queryByText('Organization member')).not.toBeInTheDocument();
  });

  it('keeps the question an answer replied to, as the asker\'s turn above it', () => {
    const asked: Message = {
      ...baseMessage,
      id: 'elicitation-question',
      authorType: 'agent',
      author: undefined,
      messageType: 'elicitation',
      text: '',
      elicitation: { ...singleSelectElicitation, status: 'answered', answer: 'compare' },
    };
    // Before the answer's own turn lands: the question, then the answer.
    const { unmount } = render(<MessageBlock {...actions} currentUserId="user-adam" currentUserName="Adam" message={asked} />);
    const question = screen.getByRole('article', { name: 'Question from Rally' });
    expect(question).toHaveTextContent(singleSelectElicitation.prompt);
    expect(question.querySelector('.message-author')).toHaveTextContent('Rally');
    expect(question.compareDocumentPosition(screen.getByLabelText('Your elicitation response')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    // Once it has: the question alone, the answer being its own row.
    render(<MessageBlock {...actions} currentUserId="user-adam" message={{ ...asked, elicitationAnswerFollows: true }} />);
    expect(screen.getByRole('article', { name: 'Question from Rally' })).toHaveTextContent(singleSelectElicitation.prompt);
    expect(screen.queryByLabelText('Your elicitation response')).toBeNull();
  });

  it('keeps a coworker visible on their elicitation response', () => {
    const elicitationMessage: Message = {
      ...baseMessage,
      id: 'message-coworker-elicitation-answer',
      authorType: 'human',
      author: { id: 'user-sam', name: 'Sam', email: 'sam@example.com', timezone: 'UTC' },
      messageType: 'elicitation',
      text: '',
      elicitation: { ...singleSelectElicitation, status: 'answered', answer: 'compare' },
    };

    render(<MessageBlock {...actions} currentUserId="user-adam" message={elicitationMessage} />);

    const response = screen.getByLabelText('Response from Sam');
    expect(response).toHaveClass('human-message', 'elicitation-response-message');
    expect(screen.getByLabelText('Elicitation response')).toHaveTextContent('Compare offer vs. RSPA');
    const header = response.querySelector('header')!;
    expect(header.lastElementChild).toHaveTextContent('Sam');
    expect(header.querySelector('.message-author-avatar')).toHaveTextContent('S');
  });

  it('renders an in-flight turn as the bubble it is about to become', () => {
    // The words are the person's own and are already on their screen in the
    // composer they came from; a placeholder standing in for them buys nothing
    // and costs the resize when the room accepts the turn. The only thing the
    // sending state changes is that it says it is still going.
    render(
      <MessageBlock
        {...actions}
        currentUserId="user-adam"
        message={{ ...baseMessage, deliveryState: 'sending', text: 'Client-only mention rendering' }}
      />,
    );

    const inFlight = screen.getByLabelText('Sending message');
    expect(inFlight).toHaveAttribute('aria-busy', 'true');
    expect(inFlight).toHaveClass('is-sending');
    expect(inFlight.querySelector('.human-message-bubble')).toBeInTheDocument();
    expect(screen.getByText('Client-only mention rendering')).toBeInTheDocument();
  });

  it('renders the surface the in-flight sweep keys on for an attachment-only turn', () => {
    // The bubble is drawn only for a turn with text, and a send can be
    // attachments alone. The in-flight sweep is painted per surface — the
    // bubble, and each attachment tile or card — so the card is the one surface
    // this turn has for it. jsdom applies no stylesheet, so what is proved here
    // is the markup: the article is marked in flight and the card is rendered
    // inside it. That the sweep is keyed on the card is `app.css`'s selector
    // list, covered by the screenshot pass rather than by this test.
    render(
      <MessageBlock
        {...actions}
        currentUserId="user-adam"
        loadAttachmentContent={async () => new Blob(['text'])}
        message={{
          ...baseMessage,
          deliveryState: 'sending',
          text: '',
          attachments: [{ id: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 4, contentAvailable: true, createdAt: baseMessage.createdAt }],
        }}
        onOpenAttachment={vi.fn()}
      />,
    );

    const inFlight = screen.getByLabelText('Sending message');
    expect(inFlight).toHaveClass('is-sending');
    expect(inFlight.querySelector('.human-message-bubble')).not.toBeInTheDocument();
    expect(inFlight.querySelector('.attachment-file-card')).toBeInTheDocument();
  });

  it('renders both the bubble and the attachment card for an in-flight turn with text and a file', () => {
    // The sweep is painted per surface, so a turn with words and a file has
    // two, and a render that fell back to one or the other would still pass
    // the two single-surface cases above.
    render(
      <MessageBlock
        {...actions}
        currentUserId="user-adam"
        loadAttachmentContent={async () => new Blob(['text'])}
        message={{
          ...baseMessage,
          deliveryState: 'sending',
          attachments: [{ id: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 4, contentAvailable: true, createdAt: baseMessage.createdAt }],
        }}
        onOpenAttachment={vi.fn()}
      />,
    );

    const inFlight = screen.getByLabelText('Sending message');
    expect(inFlight.querySelector('.human-message-bubble')).toBeInTheDocument();
    expect(inFlight.querySelector('.attachment-file-card')).toBeInTheDocument();
  });

  it('marks every queued message Unseen, however it will be delivered', () => {
    for (const deliveryState of ['steer_pending', 'queue_pending'] as const) {
      const { unmount } = render(<MessageBlock {...actions} currentUserId="user-adam"
        message={{ ...baseMessage, deliveryState }} />);
      expect(screen.getByText('Unseen')).toHaveClass('message-delivery-pill');
      unmount();
    }
  });

  it('marks a send held by a lost connection Not sent yet, and only while the connection is lost', () => {
    const message = { ...baseMessage, deliveryState: 'sending' as const };
    const { rerender } = render(<MessageBlock {...actions} currentUserId="user-adam" message={message} />);
    expect(screen.getByLabelText('Sending message')).toBeInTheDocument();
    expect(screen.queryByText('Not sent yet')).not.toBeInTheDocument();

    rerender(
      <ConversationConnectionContext.Provider value={{ interrupted: true }}>
        <MessageBlock {...actions} currentUserId="user-adam" message={message} />
      </ConversationConnectionContext.Provider>,
    );
    expect(screen.getByText('Not sent yet')).toHaveClass('message-delivery-pill');
    expect(screen.getByLabelText('Not sent yet: message from Adam')).toHaveClass('is-sending');

    // The server's acceptance clears `deliveryState`; the lost connection alone
    // never marks a turn the room already has.
    rerender(
      <ConversationConnectionContext.Provider value={{ interrupted: true }}>
        <MessageBlock {...actions} currentUserId="user-adam" message={baseMessage} />
      </ConversationConnectionContext.Provider>,
    );
    expect(screen.queryByText('Not sent yet')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Message from Adam')).toBeInTheDocument();
  });

  it('names the signed-in person over their own prompt, like every other turn', () => {
    render(<MessageBlock {...actions} currentUserId="user-adam" message={baseMessage} />);

    const own = screen.getByLabelText('Message from Adam');
    expect(own).toHaveClass('human-message');
    // The same three parts a coworker's turn carries, in the same order: the
    // reader's own messages are not the one row in the feed with no time
    // against them.
    expect(screen.getByText('Adam').closest('.message-author')).toBeInTheDocument();
    // design.html §2: the reader's own turn carries no avatar; its bubble is theirs.
    expect(own.querySelector('.message-author-avatar')).toBeNull();
    expect(own.querySelector('time')).toHaveAttribute('dateTime', baseMessage.createdAt);
  });

  it('explains an own turn nobody typed, beside the name it is attributed to', () => {
    // A suggested-work brief is stored as the selecting member's turn but is
    // written by Rally. The label is the only thing on screen that accounts for
    // a long brief appearing under their own name, so it sits in the same
    // header, between the name and the time.
    const briefMessage: Message = {
      ...baseMessage,
      id: 'message-brief',
      contextLabel: 'Expanded by Rally from suggested work',
      text: 'Trace the failed release, identify the owner, and prepare the fix.',
    };
    render(<MessageBlock {...actions} currentUserId="user-adam" message={briefMessage} />);

    const header = screen.getByRole('article', { name: 'Message from Adam' }).querySelector('header');
    const contextLabel = screen.getByText('Expanded by Rally from suggested work');
    expect(contextLabel).toHaveClass('message-context-label');
    expect(contextLabel.parentElement).toBe(header);
    expect(header?.querySelector('.message-author')).toHaveTextContent('Adam');
  });

  it('shows a coworker message in a human bubble with their byline on the trailing edge', () => {
    const coworkerMessage: Message = {
      ...baseMessage,
      id: 'message-sam',
      author: { id: 'user-sam', name: 'Sam', email: 'sam@example.com', timezone: 'America/Los_Angeles' },
    };
    render(<MessageBlock {...actions} currentUserId="user-adam" message={coworkerMessage} />);

    const row = screen.getByLabelText('Message from Sam');
    expect(row.querySelector('.human-message-bubble')).toHaveTextContent('Please investigate this.');
    const header = row.querySelector('header')!;
    expect(header.lastElementChild).toHaveClass('message-author');
    expect(header.querySelector('.message-author-avatar')).toHaveTextContent('S');
    expect(screen.getByText('Sam')).toHaveClass('message-author-name');
  });

  it('shows an externally attributed Slack member as a coworker rather than Rally', () => {
    const externalMessage: Message = {
      ...baseMessage,
      id: 'message-slack-taylor',
      authorType: 'external',
      author: undefined,
      externalActor: {
        provider: 'slack',
        providerAccountId: 'T123',
        providerUserId: 'U456',
        displayName: 'Taylor',
        avatarUrl: null,
      },
    };
    render(<MessageBlock {...actions} currentUserId="user-adam" message={externalMessage} />);

    expect(screen.getByLabelText('Message from Taylor · Slack')).toHaveClass('human-message');
    expect(screen.getByText('Taylor · Slack')).toHaveClass('message-author-name');
    expect(screen.queryByText('Rally')).not.toBeInTheDocument();
  });

  it('places assistant attachments between prose and turn actions', () => {
    render(<MessageBlock {...actions} message={{ ...baseMessage, authorType: 'agent', author: undefined,
      attachments: [{ id: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 4, contentAvailable: true, createdAt: baseMessage.createdAt }] }}
      loadAttachmentContent={async () => new Blob(['text'])} onOpenAttachment={vi.fn()} />);
    const attachment = document.querySelector('.message-attachments');
    expect(document.querySelector('.markdown-body')?.nextElementSibling).toBe(attachment);
    expect(attachment?.nextElementSibling).toHaveClass('message-actions');
  });

  it('ends the reader\'s own identity header with the author after optional context', () => {
    render(<MessageBlock {...actions} currentUserId="user-adam" message={{ ...baseMessage, contextLabel: 'Expanded by Rally' }} />);
    const header = screen.getByLabelText('Message from Adam').querySelector('header')!;
    expect(header.lastElementChild).toHaveClass('message-author');
    expect(header.querySelector('.message-context-label')?.nextElementSibling).toBe(header.lastElementChild);
  });

  it('renders sent attachments below and outside the rounded human text bubble', () => {
    const message: Message = {
      ...baseMessage,
      attachments: [{
        id: 'attachment-one',
        fileName: 'reference.png',
        mimeType: 'image/png',
        sizeBytes: 128,
        contentAvailable: true,
        createdAt: '2026-07-31T19:19:00.000Z',
      }],
    };
    const loadAttachmentContent = vi.fn(async () => new Blob(['image'], { type: 'image/png' }));
    const onOpenAttachment = vi.fn();

    render(
      <MessageBlock
        {...actions}
        currentUserId="user-adam"
        loadAttachmentContent={loadAttachmentContent}
        message={message}
        onOpenAttachment={onOpenAttachment}
      />,
    );

    const humanMessage = screen.getByLabelText('Message from Adam');
    const attachments = humanMessage.querySelector<HTMLElement>('.message-attachments');
    const bubble = humanMessage.querySelector<HTMLElement>('.human-message-bubble');
    expect(attachments).toBeInTheDocument();
    expect(bubble).toHaveTextContent('Please investigate this.');
    expect(bubble).not.toContainElement(attachments);
    expect(bubble?.nextElementSibling).toBe(attachments);
  });
});

describe('MessageBlock markdown', () => {
  it('reports a successful response copy by opaque message and channel id', async () => {
    copyText.mockReset().mockResolvedValue(undefined);
    reportTelemetryProductIntent.mockReset().mockResolvedValue(undefined);
    const message: Message = {
      ...baseMessage,
      id: '00000000-0000-4000-8000-000000000301',
      workstreamId: '00000000-0000-4000-8000-000000000302',
      authorType: 'agent',
      author: undefined,
      text: 'The bounded response.',
    };

    render(<MessageBlock {...actions} message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy response' }));

    await waitFor(() => expect(copyText).toHaveBeenCalledWith(message.text));
    expect(reportTelemetryProductIntent).toHaveBeenCalledWith({
      kind: 'content_copied', contentType: 'message_response', resourceType: 'message',
      resourceId: message.id, workstreamId: message.workstreamId,
    });
  });

  it("names a copied assistant reply by its turn, not by its rendered block", async () => {
    copyText.mockReset().mockResolvedValue(undefined);
    reportTelemetryProductIntent.mockReset().mockResolvedValue(undefined);
    const turn = 'workstream:00000000-0000-4000-8000-000000000302:substream:0:loop:turn:4';
    const message: Message = {
      ...baseMessage,
      id: `${turn}:text:0`,
      transcriptTurnId: turn,
      workstreamId: '00000000-0000-4000-8000-000000000302',
      authorType: 'agent',
      author: undefined,
      text: 'The bounded response.',
    };

    render(<MessageBlock {...actions} message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy response' }));

    await waitFor(() => expect(reportTelemetryProductIntent).toHaveBeenCalledWith({
      kind: 'content_copied', contentType: 'message_response', resourceType: 'message',
      resourceId: turn, workstreamId: message.workstreamId,
    }));
  });

  it('renders person links as non-navigating chips resolved from mention metadata', () => {
    const personId = '00000000-0000-7000-8000-000000000042';
    const message: Message = {
      ...baseMessage,
      id: 'message-person-mention',
      authorType: 'agent',
      author: undefined,
      text: `Ask [@Spoofed label](person://${personId}) for a review.`,
      mentions: [{
        type: 'person',
        personId,
        displayName: 'Ada Lovelace',
        avatarUrl: 'https://example.com/ada.png',
        startOffset: 4,
        endOffset: 67,
      }],
    };

    render(<MessageBlock {...actions} message={message} />);

    const chip = screen.getByText('Ada Lovelace').closest('.mention-chip');
    expect(chip).toHaveAttribute('data-person-id', personId);
    expect(chip?.tagName).toBe('SPAN');
    expect(screen.queryByRole('link', { name: 'Ada Lovelace' })).not.toBeInTheDocument();
    expect(screen.queryByText('@Spoofed label')).not.toBeInTheDocument();
    expect(chip?.querySelector('img')).toHaveAttribute('src', 'https://example.com/ada.png');
  });

  it("draws a person's typed @Rally as a Rally chip, but not inside code", () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-rally-mention',
      text: 'As prep @Rally, read `@Rally` and email@Rally.dev',
    };

    render(<MessageBlock {...actions} message={message} />);

    const chips = document.querySelectorAll('.mention-chip-rally');
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('RRally');
    expect(chips[0]?.querySelector('.mention-chip-avatar-rally')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('@Rally', { selector: 'code' })).toBeInTheDocument();
    expect(screen.getByText(/email@Rally\.dev/u)).toBeInTheDocument();
  });

  it("draws a typed @address as an invited chip, then as the person once they join", () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-email-mention',
      text: 'hi @dana@example.com, and @stranger@example.com and `@dana@example.com` and @[dana@example.com](mailto:dana@example.com)',
    };
    const invited = emailMentionDirectory([], [{ email: 'dana@example.com', invitedAt: '2026-07-31T20:00:00.000Z' }]);

    const { rerender } = render(
      <EmailMentionContext.Provider value={invited}><MessageBlock {...actions} message={message} /></EmailMentionContext.Provider>,
    );

    const chip = document.querySelector('.mention-chip-invited');
    expect(chip?.querySelector('.mention-chip-label')?.textContent).toBe('dana@example.com');
    expect(document.querySelectorAll('.mention-chip')).toHaveLength(1);
    // An address nobody here holds is the text that was written; code stays literal.
    expect(screen.getByText(/@stranger@example\.com/u)).toBeInTheDocument();
    expect(screen.getByText('@dana@example.com', { selector: 'code' })).toBeInTheDocument();
    // A link written out is a link, not a mention.
    expect(screen.getByRole('link', { name: 'dana@example.com' })).toHaveAttribute('href', 'mailto:dana@example.com');

    const dana = { id: '00000000-0000-7000-8000-000000000051', name: 'Dana Diaz', email: 'dana@example.com', timezone: 'UTC' };
    rerender(
      <EmailMentionContext.Provider value={emailMentionDirectory([dana], [])}><MessageBlock {...actions} message={message} /></EmailMentionContext.Provider>,
    );

    const joined = screen.getByText('Dana Diaz').closest('.mention-chip');
    expect(joined).toHaveAttribute('data-person-id', dana.id);
    expect(joined).not.toHaveClass('mention-chip-invited');
  });

  it('draws a sidekick:// link as the Sidekick chip under its current name, and text when the reader cannot see it', () => {
    const digestId = '0b8c3a52-5f0e-4d6a-9a1c-1d2e3f405162';
    const message: Message = {
      ...baseMessage,
      id: 'message-sidekick-mention',
      text: `Ask [@Old name](sidekick://${digestId}) or [@Hidden](sidekick://7f1e2d3c-4b5a-4968-8776-655443322110)`,
    };
    const directory = sidekickMentionDirectory([{ id: digestId, name: 'Daily digest', description: '', status: 'active' }]);

    const { container } = render(
      <SidekickMentionContext.Provider value={directory}><MessageBlock {...actions} message={message} /></SidekickMentionContext.Provider>,
    );

    const chip = container.querySelector('.mention-chip-sidekick');
    expect(chip).toHaveAttribute('data-sidekick-id', digestId);
    expect(chip?.querySelector('.mention-chip-label')?.textContent).toBe('Daily digest');
    expect(chip?.querySelector('svg.automation-glyph')).toBeInTheDocument();
    expect(container.querySelectorAll('.mention-chip')).toHaveLength(1);
    expect(screen.getByText('@Hidden', { selector: '.mention-text-fallback' })).toBeInTheDocument();
    // A mention names a Sidekick; it never opens anything.
    expect(container.querySelector('a')).toBeNull();
  });

  it("leaves an agent's @Rally as text", () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-rally-mention-agent',
      authorType: 'agent',
      author: undefined,
      text: 'Mention @Rally in a thread.',
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelector('.mention-chip-rally')).not.toBeInTheDocument();
  });

  it('still resolves a stored bare person: mention to a chip', () => {
    const personId = '00000000-0000-7000-8000-000000000042';
    const link = `[@Ada Lovelace](person:${personId})`;
    const message: Message = {
      ...baseMessage,
      id: 'message-person-mention-legacy',
      authorType: 'agent',
      author: undefined,
      text: `Ask ${link} for a review.`,
      mentions: [{
        type: 'person',
        personId,
        displayName: 'Ada Lovelace',
        startOffset: 4,
        endOffset: 4 + link.length,
      }],
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(screen.getByText('Ada Lovelace').closest('.mention-chip'))
      .toHaveAttribute('data-person-id', personId);
  });

  it('keeps person Markdown inert when authoritative mention metadata is absent', () => {
    const personId = '00000000-0000-7000-8000-000000000043';
    const message: Message = {
      ...baseMessage,
      id: 'message-person-mention-fallback',
      authorType: 'agent',
      author: undefined,
      text: `Ask [@Grace Hopper](person:${personId}).`,
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(screen.getByText('@Grace Hopper')).toHaveClass('mention-text-fallback');
    expect(document.querySelector('.mention-chip')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '@Grace Hopper' })).not.toBeInTheDocument();
  });

  it('does not let one authoritative range bless another link to the same person', () => {
    const personId = '00000000-0000-7000-8000-000000000043';
    const canonical = `[@Grace Hopper](person://${personId})`;
    const other = `[not a canonical mention](person://${personId})`;
    const text = `${canonical} then ${other}`;
    const message: Message = {
      ...baseMessage,
      id: 'message-person-mention-occurrence',
      authorType: 'agent',
      author: undefined,
      text,
      mentions: [{
        type: 'person',
        personId,
        displayName: 'Grace Hopper',
        startOffset: 0,
        endOffset: canonical.length,
      }],
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelectorAll('.mention-chip')).toHaveLength(1);
    expect(screen.getByText('not a canonical mention')).toHaveClass('mention-text-fallback');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('renders connection mentions as chips from their stored offsets', () => {
    const text = 'Ask @Google Drive and @Linear to sync.';
    const message: Message = {
      ...baseMessage,
      id: 'message-connector-mention',
      text,
      mentions: [
        { type: 'connector', connectorType: 'google', startOffset: 4, endOffset: 17 },
        { type: 'connector', connectorType: 'linear', startOffset: 22, endOffset: 29 },
      ],
    };

    render(<MessageBlock {...actions} message={message} />);

    const drive = screen.getByText('Google Drive').closest('.mention-chip');
    expect(drive).toHaveAttribute('data-connector-type', 'google');
    expect(drive).toHaveAttribute('data-connector-status', 'missing');
    expect(drive?.querySelector('.mention-chip-status')).toHaveTextContent('Not connected');
    expect(drive?.tagName).toBe('SPAN');
    expect(screen.getByText('Linear').closest('.mention-chip'))
      .toHaveAttribute('data-connector-type', 'linear');
    expect(screen.queryByRole('link', { name: 'Google Drive' })).not.toBeInTheDocument();
    const body = document.querySelector('.markdown-body');
    expect(body).toHaveTextContent(/Ask.*Google Drive.*Linear.*to sync/u);
    expect(drive?.querySelector('.mention-chip-connector-icon.provider-icon')).toBeInTheDocument();
  });

  it('repairs a model\'s TeX without disturbing the mention offsets beside it', () => {
    // The offsets are measured against the stored text, so normalization has to
    // run after the links are injected. Reversing the two shifts the offsets
    // past the first repair, so a slice no longer starts with `@` and its
    // mention is silently dropped rather than chipped.
    const message: Message = {
      ...baseMessage,
      authorType: 'agent',
      id: 'message-connector-mention-tex',
      text: 'Ask @Google Drive to move Backlog $\\rightarrow$ Done, and @Linear to log it.',
      mentions: [
        { type: 'connector', connectorType: 'google', startOffset: 4, endOffset: 17 },
        { type: 'connector', connectorType: 'linear', startOffset: 58, endOffset: 65 },
      ],
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(screen.getByText('Google Drive').closest('.mention-chip'))
      .toHaveAttribute('data-connector-type', 'google');
    expect(screen.getByText('Linear').closest('.mention-chip'))
      .toHaveAttribute('data-connector-type', 'linear');
    expect(document.querySelector('.markdown-body')).toHaveTextContent('Backlog → Done');
    expect(document.querySelector('.markdown-body')?.textContent).not.toContain('rightarrow');
  });

  it('shows a person\'s own message exactly as they typed it, TeX and all', () => {
    // The repair is of what a model wrote. A member who types `$\rightarrow$`
    // gets a bubble that agrees with their keyboard, not a rewrite.
    const message: Message = {
      ...baseMessage,
      id: 'message-human-tex',
      text: 'I typed $\\rightarrow$ deliberately, and paid $50.',
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelector('.human-message-bubble')?.textContent)
      .toContain('$\\rightarrow$ deliberately, and paid $50.');
  });

  it('keeps composer newlines visible in human messages alongside inline formatting', () => {
    const { container } = render(<MessageBlock {...actions} message={{
      ...baseMessage,
      text: 'First line\n**Second line**\nThird line\n\nAnother paragraph',
    }} />);

    const body = container.querySelector('.human-message-bubble .markdown-body');
    const paragraph = body?.querySelector('p');
    expect(paragraph?.querySelectorAll('br')).toHaveLength(2);
    expect(paragraph?.querySelector('strong')).toHaveTextContent('Second line');
    expect(paragraph).toHaveTextContent('First line Second line Third line');
    expect(body?.querySelectorAll('p')).toHaveLength(2);
  });

  it('preserves human code and explicit breaks without adding extra breaks', () => {
    const { container } = render(<MessageBlock {...actions} message={{
      ...baseMessage,
      text: 'First  \nSecond\n\n```text\nalpha\nbeta\n```\n\n`inline\ncode`',
    }} />);

    expect(container.querySelectorAll('.markdown-body br')).toHaveLength(1);
    expect(container.querySelector('pre')?.textContent).toContain('alpha\nbeta');
    expect(container.querySelector('.markdown-inline-code')?.textContent).toBe('inline code');
  });

  it.each(['First\r\nSecond', 'First\rSecond'])('preserves external line-ending forms: %j', (text) => {
    const { container } = render(<MarkdownBody preserveLineBreaks verbatim>{text}</MarkdownBody>);
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(container.querySelector('p')).toHaveTextContent('First Second');
    expect(container.querySelector('p')?.textContent).not.toContain('\r');
  });

  it.each(['hello\n', '\nhello', '\nhello\n'])('does not add breaks at paragraph edges: %j', (text) => {
    const { container } = render(<MarkdownBody preserveLineBreaks verbatim>{text}</MarkdownBody>);
    expect(container.querySelectorAll('br')).toHaveLength(0);
    expect(container.querySelector('p')).toHaveTextContent('hello');
  });

  it.each(['a\n<br>\nb', 'a<br>\nb', 'a\n<br>b'])('does not duplicate HTML breaks: %j', (text) => {
    const { container } = render(<MarkdownBody preserveLineBreaks verbatim>{text}</MarkdownBody>);
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(container.querySelector('p')).toHaveTextContent('a b');
  });

  it('retains breaks next to inline elements and preserves multiline mention labels', () => {
    const { container } = render(<MarkdownBody preserveLineBreaks verbatim>{
      '**First**\nSecond\n[site](https://example.com)\n[@Ada\nLovelace](person:ada-lovelace)'
    }</MarkdownBody>);
    expect(container.querySelectorAll('br')).toHaveLength(3);
    expect(screen.getByRole('link', { name: 'site' })).toHaveAttribute('href', 'https://example.com');
    expect(container.querySelector('.mention-text-fallback')).toHaveTextContent('@Ada Lovelace');
  });

  it('linkifies a naked HTTP URL and decorates it and a named HTTP link with their favicons', async () => {
    const getFavicon = vi.fn(async () => new Blob([png], { type: 'image/png' }));
    optionalAppSession.mockReturnValue({ api: { getFavicon } });
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:favicon');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    const { unmount } = render(
      <MarkdownBody>{'Read https://docs.svix.com and [Svix documentation](http://www.svix.com/docs).'}</MarkdownBody>,
    );

    expect(screen.getByRole('link', { name: 'https://docs.svix.com' }))
      .toHaveAttribute('href', 'https://docs.svix.com');
    expect(screen.getByRole('link', { name: 'Svix documentation' }))
      .toHaveAttribute('href', 'http://www.svix.com/docs');
    await waitFor(() => expect(document.querySelectorAll('.markdown-link-favicon')).toHaveLength(2));
    expect(getFavicon).toHaveBeenCalledWith('docs.svix.com');
    expect(getFavicon).toHaveBeenCalledWith('www.svix.com');
    expect(createObjectURL).toHaveBeenCalledTimes(2);

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    createObjectURL.mockRestore();
    revokeObjectURL.mockRestore();
  });

  it('requests every HTTP link favicon when the message renders', async () => {
    const getFavicon = vi.fn(async () => null);
    optionalAppSession.mockReturnValue({ api: { getFavicon } });

    render(<MarkdownBody>{'[](https://empty.example) [\u200b](https://zero-area.example) [Documentation](https://docs.example.com)'}</MarkdownBody>);

    await waitFor(() => expect(getFavicon).toHaveBeenCalledTimes(3));
    expect(getFavicon).toHaveBeenCalledWith('empty.example');
    expect(getFavicon).toHaveBeenCalledWith('zero-area.example');
    expect(getFavicon).toHaveBeenCalledWith('docs.example.com');
  });

  it('asks for no favicon while a streaming link is still being typed, and asks once its block settles', async () => {
    const getFavicon = vi.fn<(hostname: string) => Promise<Blob | null>>(async () => null);
    optionalAppSession.mockReturnValue({ api: { getFavicon } });

    const { rerender } = render(<MarkdownBody streaming>{'Settled at https://docs.example.com\n\nThen\nsee www.alph'}</MarkdownBody>);
    rerender(<MarkdownBody streaming>{'Settled at https://docs.example.com\n\nThen\nsee www.alphamount'}</MarkdownBody>);

    expect(screen.getByRole('link', { name: 'www.alphamount' })).toBeInTheDocument();
    await waitFor(() => expect(getFavicon).toHaveBeenCalledWith('docs.example.com'));
    rerender(<MarkdownBody>{'Settled at https://docs.example.com\n\nThen\nsee www.alphamountain.ai'}</MarkdownBody>);
    await waitFor(() => expect(getFavicon).toHaveBeenCalledWith('www.alphamountain.ai'));
    expect(getFavicon.mock.calls.map(([hostname]) => hostname)).not.toContain('www.alph');
    expect(getFavicon.mock.calls.map(([hostname]) => hostname)).not.toContain('www.alphamount');
  });

  it('lends settled sections no reference definition whose target is still being typed', async () => {
    const getFavicon = vi.fn<(hostname: string) => Promise<Blob | null>>(async () => null);
    optionalAppSession.mockReturnValue({ api: { getFavicon } });
    const body = (target: string): string => `## Overview\n\nRead [Alpha][1] first.\n\n## Sources\n\nListed below.\n\n[1]: https://${target}`;

    const { rerender } = render(<MarkdownBody collapseHeadings streaming>{body('www.alph')}</MarkdownBody>);
    rerender(<MarkdownBody collapseHeadings streaming>{body('www.alphamount')}</MarkdownBody>);
    rerender(<MarkdownBody collapseHeadings>{body('www.alphamountain.ai')}</MarkdownBody>);

    await waitFor(() => expect(getFavicon).toHaveBeenCalledWith('www.alphamountain.ai'));
    expect(getFavicon.mock.calls.map(([hostname]) => hostname)).not.toContain('www.alph');
    expect(getFavicon.mock.calls.map(([hostname]) => hostname)).not.toContain('www.alphamount');
  });

  it('asks for no favicon while a collapsible heading link is still being typed', async () => {
    const getFavicon = vi.fn<(hostname: string) => Promise<Blob | null>>(async () => null);
    optionalAppSession.mockReturnValue({ api: { getFavicon } });
    const body = (target: string): string => `## Overview\n\nFirst.\n\n## See ${target}`;

    const { rerender } = render(<MarkdownBody collapseHeadings streaming>{body('www.alph')}</MarkdownBody>);
    rerender(<MarkdownBody collapseHeadings streaming>{body('www.alphamount')}</MarkdownBody>);
    rerender(<MarkdownBody collapseHeadings>{body('www.alphamountain.ai')}</MarkdownBody>);

    await waitFor(() => expect(getFavicon).toHaveBeenCalledWith('www.alphamountain.ai'));
    expect(getFavicon.mock.calls.map(([hostname]) => hostname)).not.toContain('www.alph');
    expect(getFavicon.mock.calls.map(([hostname]) => hostname)).not.toContain('www.alphamount');
  });

  it('keeps a multiline connector mention as a chip', () => {
    const text = 'Ask @Google\nDrive\nto sync';
    const { container } = render(<MessageBlock {...actions} message={{
      ...baseMessage,
      text,
      mentions: [{ type: 'connector', connectorType: 'google', startOffset: 4, endOffset: 17 }],
    }} />);
    expect(container.querySelector('[data-connector-type="google"]')).toHaveClass('mention-chip');
    expect(container.querySelectorAll('.markdown-body br')).toHaveLength(1);
  });

  it('combines visible line breaks with streaming pending citations', () => {
    const { container } = render(<MarkdownBody preserveLineBreaks streaming>{'First\nSecond[^pending] and more'}</MarkdownBody>);
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect(container.querySelector('.citation-pill-pending')).toBeInTheDocument();
  });

  it('draws the streaming caret after the last character, inside its paragraph', () => {
    const { container } = render(<MessageBlock {...actions} message={{ ...baseMessage, authorType: 'agent', author: undefined, streaming: true, text: 'Looking now.\n\nI' }} />);
    const carets = container.querySelectorAll('.streaming-caret');
    expect(carets).toHaveLength(1);
    expect(carets[0]!.parentElement?.tagName).toBe('P');
    expect(carets[0]!.parentElement?.textContent).toBe('I');
  });

  it('draws the streaming caret in the last list item, after a link rather than inside it', () => {
    const { container } = render(<MessageBlock {...actions} message={{ ...baseMessage, authorType: 'agent', author: undefined, streaming: true, text: '- one\n- see [docs](https://example.com)' }} />);
    const caret = container.querySelector('.streaming-caret');
    expect(caret?.parentElement?.tagName).toBe('LI');
    expect(caret?.previousElementSibling?.tagName).toBe('A');
  });

  it('keeps the streaming caret out of an open code block, whose text is its source', () => {
    const { container } = render(<MessageBlock {...actions} message={{ ...baseMessage, authorType: 'agent', author: undefined, streaming: true, text: '```\nconst a = 1;\n' }} />);
    expect(container.querySelector('pre')?.textContent).toContain('const a = 1;');
    expect(container.querySelector('pre')?.textContent).not.toContain('[object Object]');
    expect(container.querySelector('pre .streaming-caret')).toBeNull();
    expect(container.querySelectorAll('.streaming-caret')).toHaveLength(1);
  });

  it.each([
    ['labelled', '```ts\nconst a = 1;\n'],
    ['unlabelled', 'Intro\n\n```\nconst a = 1;\n```\n\n'],
  ])('keeps a streaming %s fence a code block', (_kind, text) => {
    const { container } = render(<MessageBlock {...actions} message={{ ...baseMessage, authorType: 'agent', author: undefined, streaming: true, text }} />);
    expect(container.querySelector('.markdown-code-block')).not.toBeNull();
    expect(container.querySelector('.markdown-inline-code')).toBeNull();
    expect(container.textContent).not.toContain('[object Object]');
  });

  it('draws the caret alone before any text arrives, and none once the message settles', () => {
    const view = render(<MessageBlock {...actions} message={{ ...baseMessage, authorType: 'agent', author: undefined, streaming: true, text: '' }} />);
    expect(view.container.querySelectorAll('.streaming-caret')).toHaveLength(1);
    view.rerender(<MessageBlock {...actions} message={{ ...baseMessage, authorType: 'agent', author: undefined, streaming: false, text: 'Done.' }} />);
    expect(view.container.querySelector('.streaming-caret')).toBeNull();
  });

  it('keeps document soft wrapping separate from human chat line breaks', () => {
    const { container } = render(<MarkdownBody verbatim>{'First line\nSecond line'}</MarkdownBody>);
    expect(container.querySelector('br')).toBeNull();
    expect(container.querySelector('p')?.textContent).toBe('First line\nSecond line');
  });

  it('renders a person: target that is not an id as text, never as a link', () => {
    // `defaultUrlTransform` would empty the href; the urlTransform whitelist
    // is what lets the fallback branch see the scheme and refuse the anchor.
    const message: Message = {
      ...baseMessage,
      authorType: 'agent',
      id: 'message-person-not-an-id',
      text: 'Ask [@Ada](person:ada-lovelace) please.',
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(screen.getByText('@Ada').closest('.mention-text-fallback')).not.toBeNull();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('leaves connection text alone when its offsets do not name a mention', () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-connector-mention-stale',
      text: 'Ask @Google Drive to sync.',
      mentions: [{ type: 'connector', connectorType: 'google', startOffset: 0, endOffset: 3 }],
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelector('.mention-chip')).not.toBeInTheDocument();
    expect(document.querySelector('.markdown-body')).toHaveTextContent('Ask @Google Drive to sync.');
  });

  it('escapes connection labels and ignores overlapping or malformed ranges', () => {
    expect(withConnectorMentionLinks('Ping @Ops [beta]', [
      { type: 'connector', connectorType: 'ops', startOffset: 5, endOffset: 16 },
    ], 'tok')).toBe('Ping [@Ops \\[beta\\]](connector://tok:ops)');

    expect(withConnectorMentionLinks('Ping @Ops *now* & co', [
      { type: 'connector', connectorType: 'ops', startOffset: 5, endOffset: 20 },
    ], 'tok')).toBe('Ping [@Ops \\*now\\* &amp; co](connector://tok:ops)');

    expect(withConnectorMentionLinks('Ping @Ops', [
      { type: 'connector', connectorType: 'ops', startOffset: 5, endOffset: 9 },
      { type: 'connector', connectorType: 'ops', startOffset: 6, endOffset: 9 },
    ], 'tok')).toBe('Ping [@Ops](connector://tok:ops)');

    expect(withConnectorMentionLinks('Ping @Ops', [
      { type: 'connector', connectorType: 'ops', startOffset: 5, endOffset: 40 },
      { type: 'person', personId: 'user-1', startOffset: 0, endOffset: 4 },
    ], 'tok')).toBe('Ping @Ops');
  });

  it('renders ampersands in connection labels literally instead of as entities', () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-connector-mention-ampersand',
      text: 'Ask @R&D and @A &copy;.',
      mentions: [
        { type: 'connector', connectorType: 'research', startOffset: 4, endOffset: 8 },
        { type: 'connector', connectorType: 'archive', startOffset: 13, endOffset: 22 },
      ],
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(screen.getByText('R&D').closest('.mention-chip')).not.toBeNull();
    expect(screen.getByText('A &copy;').closest('.mention-chip')).not.toBeNull();
    expect(document.querySelector('.markdown-body')).not.toHaveTextContent('A ©');
  });

  it('mints a distinct connector token per call', () => {
    expect(createConnectorMentionToken()).not.toBe(createConnectorMentionToken());
    expect(createConnectorMentionToken()).toMatch(/^[0-9a-z]+$/u);
  });

  it('does not chip a hand-authored connector link that no mention backs', () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-connector-forged',
      authorType: 'agent',
      author: undefined,
      text: 'Routed through [@Slack workspace](connector:slack) already.',
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelector('.mention-chip')).not.toBeInTheDocument();
    expect(screen.getByText('@Slack workspace')).toHaveClass('mention-text-fallback');
    expect(screen.queryByRole('link', { name: '@Slack workspace' })).not.toBeInTheDocument();
  });

  it('does not let a forged link borrow a label from a genuine mention beside it', () => {
    const text = 'Ping @Ops and [@Ops](connector:ops) again';
    const message: Message = {
      ...baseMessage,
      id: 'message-connector-borrowed',
      authorType: 'agent',
      author: undefined,
      text,
      mentions: [{ type: 'connector', connectorType: 'ops', startOffset: 5, endOffset: 9 }],
    };

    render(<MessageBlock {...actions} message={message} />);

    // The genuine occurrence chips; the hand-authored one beside it does not.
    const chips = [...document.querySelectorAll('.mention-chip')];
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveAttribute('data-connector-type', 'ops');
    expect(document.querySelector('.mention-text-fallback')).toHaveTextContent('@Ops');
  });

  it('renders a message carrying a malformed connector escape without throwing', () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-connector-malformed',
      authorType: 'agent',
      author: undefined,
      text: 'See [broken](connector:%) and carry on.',
    };

    expect(() => render(<MessageBlock {...actions} message={message} />)).not.toThrow();
    expect(document.querySelector('.markdown-body')).toHaveTextContent('See broken and carry on.');
    expect(document.querySelector('.mention-chip')).not.toBeInTheDocument();
  });

  it('does not treat legacy mention links as person chips', () => {
    const personId = '00000000-0000-7000-8000-000000000044';
    const message: Message = {
      ...baseMessage,
      id: 'message-legacy-mention',
      authorType: 'agent',
      author: undefined,
      text: `Ask [@Legacy](mention:${personId}).`,
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelector('.mention-chip')).not.toBeInTheDocument();
    expect(screen.getByText('@Legacy').closest('a')).toHaveAttribute('href', '');
  });

  it('renders GFM structure with external links, inline code, tables, and highlighted code blocks', () => {
    const markdownMessage: Message = {
      ...baseMessage,
      id: 'message-markdown',
      authorType: 'agent',
      author: undefined,
      text: [
        '## Harness API',
        '',
        'Read **the docs** at [docs/bind.md](https://example.com/docs/bind.md) and use `load_tool_group`.',
        '',
        '| Gate | Result |',
        '| --- | --- |',
        '| `pnpm typecheck` | Pass |',
        '',
        '---',
        '',
        '```ts',
        'interface ToolGroup {',
        '  name: string;',
        '}',
        '```',
      ].join('\n'),
    };

    render(<MessageBlock {...actions} collapseHeadings message={markdownMessage} />);

    expect(screen.getByRole('heading', { name: 'Harness API' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'docs/bind.md' })).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: 'docs/bind.md' })).toHaveAttribute('target', '_blank');
    expect(screen.getByText('load_tool_group')).toHaveClass('markdown-inline-code');
    expect(screen.getByRole('table')).toHaveAttribute('data-column-count', '2');
    expect(screen.getByRole('table').parentElement).toHaveClass('markdown-table-scroll');
    expect(document.querySelector('.markdown-body hr')).toBeInTheDocument();
    expect(document.querySelector('.markdown-code-block')).toHaveAttribute('data-language', 'ts');
    expect(screen.getByText('TypeScript')).toHaveClass('markdown-code-language');
    const copyButton = screen.getByRole('button', { name: 'Copy code' });
    expect(copyButton).toBeInTheDocument();
    // The point of the header is that the button sits outside the scrolling
    // `pre`, reachable at any scroll position — this pins that structure down
    // rather than just the button's presence somewhere in the document.
    expect(copyButton.closest('.markdown-code-block-header')).not.toBeNull();
  });

  it('gives an unlabelled fence no language caption, just the copy button', () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-unlabelled-fence',
      authorType: 'agent',
      author: undefined,
      text: '```\nconst ready = true;\n```',
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelector('.markdown-code-block')).toHaveAttribute('data-language', 'plain');
    expect(document.querySelector('.markdown-code-language')).toHaveTextContent('');
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
  });

  it('tracks the column count so wide tables overflow instead of compressing', () => {
    const wideTableMessage: Message = {
      ...baseMessage,
      id: 'message-wide-table',
      authorType: 'agent',
      author: undefined,
      text: [
        '| Service | Region | Status | Version | Owner | Last deploy | Requests | Error rate |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        '| API | US West | Healthy | 2.8.4 | Platform | 12m ago | 48,291 | 0.03% |',
      ].join('\n'),
    };

    render(<MessageBlock {...actions} message={wideTableMessage} />);

    const table = screen.getByRole('table');
    expect(table).toHaveAttribute('data-column-count', '8');
    expect(table.parentElement).toHaveClass('fade-x', 'fade-scrollbar-safe-x');
  });

  it('turns HTML break tags into line breaks in tables and in prose, not in code', () => {
    // Models write `<br/>` inside GFM table cells because a real newline ends
    // the row, and they write the same tag in ordinary paragraphs. Neither is
    // HTML this renderer parses — `rehype-raw` is off — so the tags used to
    // print as characters (or vanish, when micromark classifies them as html).
    render(
      <MarkdownBody>
        {[
          'Line one<br/>Line two',
          '',
          '| Phase | Deliverables |',
          '| --- | --- |',
          '| One | `src/a.ts` <br/>• migrations<br/>• tests |',
          '',
          'A <div>stay</div> and a <br class="x"> stay text.',
          '',
          'Keep a `a<br/>b` span, and a fence:',
          '',
          '```html',
          '<br/>',
          '```',
        ].join('\n')}
      </MarkdownBody>,
    );

    const body = document.querySelector('.markdown-body')!;
    const paragraph = body.querySelector('p')!;
    expect(paragraph.querySelectorAll('br')).toHaveLength(1);
    expect(paragraph.firstChild?.textContent).toBe('Line one');
    expect(paragraph.lastChild?.textContent?.trim()).toBe('Line two');

    const cell = screen.getByRole('cell', { name: /src\/a\.ts/u });
    expect(cell.querySelectorAll('br')).toHaveLength(2);
    expect(cell.textContent).not.toContain('<br');
    expect(cell.querySelector('.markdown-inline-code')?.textContent).toBe('src/a.ts');

    const taggedParagraph = Array.from(body.querySelectorAll('p'))
      .find((candidate) => candidate.textContent?.includes('<br class="x">'));
    expect(taggedParagraph).toBeDefined();
    expect(taggedParagraph?.querySelectorAll('br')).toHaveLength(0);
    expect(taggedParagraph?.textContent).toContain('<div>stay</div>');
    expect(screen.getByText('a<br/>b')).toHaveClass('markdown-inline-code');
    expect(document.querySelector('.markdown-code-block')?.textContent).toContain('<br/>');
  });

  it('rewrites break tags in a verbatim document the same way', () => {
    // The inspector and the lightbox are verbatim because TeX repair must not
    // rewrite a file. A break tag in that file is still a line break the
    // renderer should honour — it is not TeX.
    render(<MarkdownBody verbatim>{'Hello<br />there'}</MarkdownBody>);
    const paragraph = document.querySelector('.markdown-body p')!;
    expect(paragraph.querySelectorAll('br')).toHaveLength(1);
    expect(paragraph.firstChild?.textContent).toBe('Hello');
    expect(paragraph.lastChild?.textContent?.trim()).toBe('there');
  });

  it.each([false, true])('keeps escaped break-tag text when verbatim is %s', (verbatim) => {
    const source = 'Backslash \\<br/> and entity &lt;br/&gt; stay text.';
    render(<MarkdownBody verbatim={verbatim}>{source}</MarkdownBody>);

    const paragraph = document.querySelector('.markdown-body p')!;
    expect(paragraph.querySelectorAll('br')).toHaveLength(0);
    expect(paragraph.textContent).toBe('Backslash <br/> and entity <br/> stay text.');
  });

  it('renders unsupported fenced languages as plain text without losing their label', () => {
    const message: Message = {
      ...baseMessage,
      id: 'message-unsupported-language',
      authorType: 'agent',
      author: undefined,
      text: '```brainfuck\n+[-->-[>>+>-----<<]<--<---]>-.\n```',
    };

    render(<MessageBlock {...actions} message={message} />);

    expect(document.querySelector('.markdown-code-block')).toHaveAttribute('data-language', 'brainfuck');
    expect(document.querySelector('.prism-code')).toHaveClass('language-plain');
    expect(screen.getByText('+[-->-[>>+>-----<<]<--<---]>-.')).toBeVisible();
    expect(screen.getByText('Brainfuck')).toHaveClass('markdown-code-language');
  });

  it('renders a completed Mermaid fence as a strict, theme-aware diagram', async () => {
    mermaidRender.mockResolvedValueOnce({ svg: '<svg viewBox="0 0 40 20"><text>Rendered graph</text></svg>' });
    const message: Message = {
      ...baseMessage,
      id: 'message-mermaid',
      authorType: 'agent',
      author: undefined,
      text: '```mermaid\ngraph TD; A-->B\n```',
    };

    const { container } = render(<MessageBlock {...actions} message={message} />);

    expect(await screen.findByRole('img', { name: 'Mermaid diagram' })).toBeVisible();
    expect(container.querySelector('.markdown-mermaid-diagram svg')).not.toBeNull();
    expect(container.querySelector('.markdown-mermaid-svg')).toHaveStyle({ width: '40px' });
    expect(screen.getByText('Rendered graph')).toBeVisible();
    expect(initializeMermaid).toHaveBeenCalledWith(expect.objectContaining({
      altFontFamily: 'token-font',
      fontFamily: 'token-font',
      fontSize: 13,
      flowchart: { htmlLabels: false },
      htmlLabels: false,
      securityLevel: 'strict',
      startOnLoad: false,
      suppressErrorRendering: true,
      theme: 'base',
      look: 'classic',
      themeCSS: 'token-derived-theme',
      themeVariables: { primaryColor: 'token' },
    }));
    expect(initializeMermaid.mock.calls[0]?.[0]?.secure).toEqual(expect.arrayContaining([
      'securityLevel',
      'htmlLabels',
      'theme',
      'themeCSS',
      'themeVariables',
      'fontFamily',
      'altFontFamily',
      'fontSize',
      'look',
    ]));
    expect(mermaidRender).toHaveBeenCalledWith(expect.stringMatching(/^rally-mermaid-[A-Za-z0-9_-]+$/u), 'graph TD; A-->B');
    expect(screen.getByRole('img', { name: 'Mermaid diagram' })).toHaveAccessibleDescription('Diagram source: graph TD; A-->B');
    expect(screen.getByText('Mermaid')).toHaveClass('markdown-code-language');
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
  });

  it('keeps invalid Mermaid readable as source', async () => {
    mermaidRender.mockRejectedValueOnce(new Error('syntax error'));

    render(<MarkdownBody>{'```mermaid\nnot a diagram\n```'}</MarkdownBody>);

    fireEvent.click(await screen.findByRole('button', { name: 'Diagram details' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Couldn’t render diagram; showing source.');
    expect(screen.getByText('not a diagram')).toBeVisible();
  });

  it('rejects Mermaid source above its configured text limit before parsing', async () => {
    const parseCallBaseline = getMermaidDiagram.mock.calls.length;
    const renderCallBaseline = mermaidRender.mock.calls.length;
    getMermaidConfig.mockReturnValueOnce({ maxTextSize: 12 });

    render(<MarkdownBody>{'```mermaid\ngraph TD; A-->B\n```'}</MarkdownBody>);

    fireEvent.click(await screen.findByRole('button', { name: 'Diagram details' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Couldn’t render diagram; showing source.');
    expect(getMermaidDiagram).toHaveBeenCalledTimes(parseCallBaseline);
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline);
  });

  it('rejects external resources in Mermaid SVG style blocks', async () => {
    mermaidRender.mockResolvedValueOnce({
      svg: '<svg viewBox="0 0 40 20"><style>.node { fill: url(https://example.invalid/beacon); }</style><text>Unsafe graph</text></svg>',
    });

    render(<MarkdownBody>{'```mermaid\ngraph TD; A-->B\n```'}</MarkdownBody>);

    fireEvent.click(await screen.findByRole('button', { name: 'Diagram details' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Couldn’t render diagram; showing source.');
    expect(screen.queryByText('Unsafe graph')).toBeNull();
  });

  it('rejects forbidden elements in generated Mermaid SVG', async () => {
    mermaidRender.mockResolvedValueOnce({
      svg: '<svg viewBox="0 0 40 20"><foreignObject><div>Unsafe graph</div></foreignObject></svg>',
    });

    render(<MarkdownBody>{'```mermaid\ngraph TD; A-->B\n```'}</MarkdownBody>);

    fireEvent.click(await screen.findByRole('button', { name: 'Diagram details' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Couldn’t render diagram; showing source.');
    expect(screen.queryByText('Unsafe graph')).toBeNull();
  });

  it('rejects parsed Mermaid CSS resources before rendering', async () => {
    const renderCallBaseline = mermaidRender.mock.calls.length;
    getMermaidDiagram.mockResolvedValueOnce({
      db: { getClasses: () => new Map([['remote', { styles: ['fill:url(https://example.invalid/beacon)'] }]]) },
    });

    render(<MarkdownBody>{'```mermaid\nflowchart TD; A-->B\n```'}</MarkdownBody>);

    fireEvent.click(await screen.findByRole('button', { name: 'Diagram details' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Couldn’t render diagram; showing source.');
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline);
  });

  it('rejects parsed block styles before rendering', async () => {
    const renderCallBaseline = mermaidRender.mock.calls.length;
    getMermaidDiagram.mockResolvedValueOnce({
      db: { getBlocksFlat: () => [{ styles: ['fill:url(https://example.invalid/beacon)'] }] },
    });

    render(<MarkdownBody>{'```mermaid\nblock-beta\n  A["Review"]\n```'}</MarkdownBody>);

    fireEvent.click(await screen.findByRole('button', { name: 'Diagram details' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Couldn’t render diagram; showing source.');
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline);
  });

  it('rejects diagram-independent CSS resource functions before rendering', async () => {
    const renderCallBaseline = mermaidRender.mock.calls.length;
    const source = `block-beta
  A["Review"]
  style A fill:url(https://example.invalid/beacon.svg)`;

    render(<MarkdownBody>{`\`\`\`mermaid\n${source}\n\`\`\``}</MarkdownBody>);

    fireEvent.click(await screen.findByRole('button', { name: 'Diagram details' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Couldn’t render diagram; showing source.');
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline);
  });

  it('allows CSS-looking text in a Mermaid label', async () => {
    const renderCallBaseline = mermaidRender.mock.calls.length;
    mermaidRender.mockResolvedValueOnce({ svg: '<svg viewBox="0 0 40 20"><text>Read url(https://example.com)</text></svg>' });
    const source = 'flowchart TD\n  A["Read url(https://example.com)"]';

    render(<MarkdownBody>{`\`\`\`mermaid\n${source}\n\`\`\``}</MarkdownBody>);

    expect(await screen.findByRole('img', { name: 'Mermaid diagram' })).toBeVisible();
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1);
  });

  it('keeps Mermaid source in stills, glances, and streams, then renders the settled turn', async () => {
    const renderCallBaseline = mermaidRender.mock.calls.length;
    mermaidRender.mockResolvedValueOnce({ svg: '<svg viewBox="0 0 40 20"><text>Settled graph</text></svg>' });
    const markdown = '```mermaid\ngraph TD; A-->B\n```';
    const view = render(<MarkdownBody still>{markdown}</MarkdownBody>);

    expect(screen.getByText('graph TD; A-->B')).toBeVisible();
    expect(screen.queryByRole('img', { name: 'Mermaid diagram' })).toBeNull();

    view.rerender(<MarkdownBody glance>{markdown}</MarkdownBody>);
    expect(screen.getByText('graph TD; A-->B')).toBeVisible();
    expect(screen.queryByRole('img', { name: 'Mermaid diagram' })).toBeNull();

    view.rerender(<MarkdownBody streaming>{markdown}</MarkdownBody>);
    expect(screen.getByText('graph TD; A-->B')).toBeVisible();
    expect(screen.queryByRole('img', { name: 'Mermaid diagram' })).toBeNull();

    view.rerender(<MarkdownBody>{markdown}</MarkdownBody>);
    expect(await screen.findByRole('img', { name: 'Mermaid diagram' })).toBeVisible();
    expect(screen.getByText('Settled graph')).toBeVisible();
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1);
  });

  it('serialises Mermaid renders and resolves each theme when its queued work starts', async () => {
    let resolveFirst!: (value: { svg: string }) => void;
    const firstRender = new Promise<{ svg: string }>((resolve) => { resolveFirst = resolve; });
    const renderCallBaseline = mermaidRender.mock.calls.length;
    const themeCallBaseline = readMermaidThemeConfig.mock.calls.length;
    mermaidRender
      .mockImplementationOnce(() => firstRender)
      .mockResolvedValueOnce({ svg: '<svg viewBox="0 0 40 20"><text>Second graph</text></svg>' });

    render(
      <>
        <MarkdownBody>{'```mermaid\ngraph TD; A-->B\n```'}</MarkdownBody>
        <MarkdownBody>{'```mermaid\ngraph TD; C-->D\n```'}</MarkdownBody>
      </>,
    );

    await waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1));
    expect(readMermaidThemeConfig).toHaveBeenCalledTimes(themeCallBaseline + 1);

    await act(async () => { resolveFirst({ svg: '<svg viewBox="0 0 40 20"><text>First graph</text></svg>' }); });

    await waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 2));
    expect(readMermaidThemeConfig).toHaveBeenCalledTimes(themeCallBaseline + 2);
    expect(screen.getByText('First graph')).toBeVisible();
    expect(await screen.findByText('Second graph')).toBeVisible();
  });

  it('skips Mermaid work that unmounts before its turn in the render queue', async () => {
    let resolveFirst!: (value: { svg: string }) => void;
    const firstRender = new Promise<{ svg: string }>((resolve) => { resolveFirst = resolve; });
    const renderCallBaseline = mermaidRender.mock.calls.length;
    mermaidRender
      .mockImplementationOnce(() => firstRender)
      .mockResolvedValueOnce({ svg: '<svg viewBox="0 0 40 20"><text>Discarded graph</text></svg>' });

    render(<MarkdownBody>{'```mermaid\ngraph TD; A-->B\n```'}</MarkdownBody>);
    const queued = render(<MarkdownBody>{'```mermaid\ngraph TD; C-->D\n```'}</MarkdownBody>);
    await waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1));

    queued.unmount();
    await act(async () => {
      resolveFirst({ svg: '<svg viewBox="0 0 40 20"><text>Kept graph</text></svg>' });
      await Promise.resolve();
    });

    expect(await screen.findByText('Kept graph')).toBeVisible();
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1);
  });

  it('skips Mermaid rendering when work unmounts during resource preflight', async () => {
    let resolvePreflight!: (value: { db: object }) => void;
    const pendingPreflight = new Promise<{ db: object }>((resolve) => { resolvePreflight = resolve; });
    const parseCallBaseline = getMermaidDiagram.mock.calls.length;
    const renderCallBaseline = mermaidRender.mock.calls.length;
    getMermaidDiagram.mockImplementationOnce(() => pendingPreflight);
    mermaidRender.mockResolvedValue({ svg: '<svg viewBox="0 0 40 20"><text>Current graph</text></svg>' });

    const stale = render(<MarkdownBody>{'```mermaid\ngraph TD; A-->B\n```'}</MarkdownBody>);
    await waitFor(() => expect(getMermaidDiagram).toHaveBeenCalledTimes(parseCallBaseline + 1));
    stale.unmount();
    render(<MarkdownBody>{'```mermaid\ngraph TD; C-->D\n```'}</MarkdownBody>);

    await act(async () => { resolvePreflight({ db: {} }); });

    expect(await screen.findByRole('img', { name: 'Mermaid diagram' })).toBeVisible();
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1);
  });

  it('re-renders a settled Mermaid diagram when the resolved theme changes', async () => {
    const renderCallBaseline = mermaidRender.mock.calls.length;
    mermaidRender.mockResolvedValue({ svg: '<svg viewBox="0 0 40 20"><text>Themed graph</text></svg>' });

    const view = render(<MarkdownBody>{'```mermaid\ngraph TD; A-->B\n```'}</MarkdownBody>);
    await waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1));

    act(() => { applyTheme('dark'); });

    await waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 2));
    view.unmount();
    act(() => { applyTheme('light'); });
  });

  it('keeps a settled Mermaid diagram mounted when message metadata refreshes', async () => {
    const renderCallBaseline = mermaidRender.mock.calls.length;
    mermaidRender.mockResolvedValue({ svg: '<svg viewBox="0 0 40 20"><text>Stable graph</text></svg>' });
    const markdown = '```mermaid\ngraph TD; A-->B\n```';
    const view = render(<MarkdownBody mentions={[]}>{markdown}</MarkdownBody>);

    expect(await screen.findByText('Stable graph')).toBeVisible();
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1);

    // A new array is what production transcript hydration supplies even when
    // the message has no changed mentions.
    view.rerender(<MarkdownBody mentions={[]}>{markdown}</MarkdownBody>);
    await act(async () => { await Promise.resolve(); });

    expect(screen.getByText('Stable graph')).toBeVisible();
    expect(mermaidRender).toHaveBeenCalledTimes(renderCallBaseline + 1);
  });

  it('keeps code copy retryable when clipboard access is unavailable', async () => {
    copyText.mockRejectedValueOnce(new Error('clipboard unavailable'));
    const message: Message = {
      ...baseMessage,
      id: 'message-copy-failure',
      authorType: 'agent',
      author: undefined,
      text: '```ts\nconst ready = true;\n```',
    };

    render(<MessageBlock {...actions} message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));

    await waitFor(() => expect(copyText).toHaveBeenCalledWith('const ready = true;'));
    // The control says so, and the same click is the retry.
    const failed = await screen.findByRole('button', { name: 'Copy failed — click to retry' });
    expect(failed).toBeEnabled();
    const writes = copyText.mock.calls.length;
    fireEvent.click(failed);
    await screen.findByRole('button', { name: 'Code copied' });
    expect(copyText.mock.calls).toHaveLength(writes + 1);
  });
});

describe('MessageBlock export actions', () => {
  const agentMessage: Message = {
    ...baseMessage,
    id: 'message-agent-export',
    authorType: 'agent',
    author: undefined,
    text: '## Quarterly pipeline review\n\nThe **Northwind** renewal is at risk.',
    createdAt: '2026-08-13T09:00:00.000Z',
  };

  beforeEach(() => {
    vi.setSystemTime(new Date('2026-08-13T18:00:00.000Z'));
    // The renderer reads the Rally mark out of its own bundle before it can
    // ask for an export; jsdom has no server to fetch it from.
    vi.stubGlobal('fetch', vi.fn(async () => ({
      blob: async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
    })));
  });

  afterEach(() => {
    vi.useRealTimers();
    exportMessage.mockClear();
    exportMessage.mockResolvedValue({ saved: true });
    desktopServicesAvailable.mockReturnValue(true);
  });

  it('sends the same markdown the feed rendered, under a name taken from the message', async () => {
    render(<MessageBlock {...actions} message={agentMessage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save response as an image' }));

    await waitFor(() => expect(exportMessage).toHaveBeenCalledTimes(1));
    const request = exportMessage.mock.calls[0]?.[0];
    expect(request?.format).toBe('image');
    expect(request?.fileName).toBe('quarterly-pipeline-review-2026-08-13');
    // The card is built from `MarkdownBody`'s own DOM, so a heading is a heading
    // and emphasis survives — not the raw markdown, and not text.
    expect(request?.contentHtml).toContain('<h2>Quarterly pipeline review</h2>');
    expect(request?.contentHtml).toContain('<strong>Northwind</strong>');
    expect(request?.logoDataUrl).toMatch(/^data:image\/png;base64,/u);
  });

  it('saves a verbatim message with the line breaks it was drawn with', async () => {
    render(<MessageActions subject="message" text={'First line\nSecond line'} verbatim />);

    fireEvent.click(screen.getByRole('button', { name: 'Save message as an image' }));

    await waitFor(() => expect(exportMessage).toHaveBeenCalledTimes(1));
    expect(exportMessage.mock.calls[0]?.[0].contentHtml).toMatch(/First line<br\/?>\s*Second line/u);
  });

  it('saves the text a host drew, chips included, while Copy keeps the stored words', async () => {
    const personId = '00000000-0000-7000-8000-000000000044';
    const link = `[@Ada Lovelace](person:${personId})`;
    render(<MessageActions
      rendered={{ text: `Ask ${link}.`, mentions: [{ type: 'person', personId, displayName: 'Ada Lovelace', startOffset: 4, endOffset: 4 + link.length }] }}
      subject="message"
      text="Ask @Ada Lovelace."
    />);

    fireEvent.click(screen.getByRole('button', { name: 'Save message as an image' }));
    await waitFor(() => expect(exportMessage).toHaveBeenCalledTimes(1));
    expect(exportMessage.mock.calls[0]?.[0].contentHtml).toContain(`data-person-id="${personId}"`);

    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
    await waitFor(() => expect(copyText).toHaveBeenLastCalledWith('Ask @Ada Lovelace.'));
  });

  it('asks for a PDF from the button beside it', async () => {
    render(<MessageBlock {...actions} message={agentMessage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save response as a PDF' }));

    await waitFor(() => expect(exportMessage).toHaveBeenCalledWith(expect.objectContaining({ format: 'pdf' })));
  });

  it('holds both buttons closed while one export is in flight', async () => {
    let finish = (): void => undefined;
    exportMessage.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return { saved: true };
    });
    render(<MessageBlock {...actions} message={agentMessage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save response as an image' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save response as a PDF' })).toBeDisabled());
    await act(async () => { finish(); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save response as a PDF' })).toBeEnabled());
  });

  it('says so when the file could not be made, and stays quiet when the dialog was dismissed', async () => {
    exportMessage.mockRejectedValueOnce(new Error('no surface'));
    const { rerender } = render(<MessageBlock {...actions} message={agentMessage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save response as an image' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('The image could not be saved.');

    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    exportMessage.mockResolvedValueOnce({ saved: false });
    rerender(<MessageBlock {...actions} message={{ ...agentMessage, id: 'message-agent-dismissed' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save response as a PDF' }));
    await waitFor(() => expect(exportMessage).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('PDF failed')).not.toBeInTheDocument();
  });

  it('keeps a failure until acknowledged even when the pointer leaves the row', async () => {
    exportMessage.mockRejectedValueOnce(new Error('no surface'));
    const { container } = render(<MessageBlock {...actions} message={agentMessage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save response as an image' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('The image could not be saved.');

    fireEvent.pointerLeave(container.querySelector('.message-actions')!);

    expect(screen.getByRole('alertdialog')).toHaveTextContent('The image could not be saved.');
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save response as an image' })).toBeEnabled();
  });

  it('offers nothing to save where there is no desktop to save it with', () => {
    desktopServicesAvailable.mockReturnValue(false);

    render(<MessageBlock {...actions} message={agentMessage} />);

    expect(screen.getByRole('button', { name: 'Copy response' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save response as an image' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save response as a PDF' })).not.toBeInTheDocument();
  });
});

describe('MessageBlock speech action', () => {
  it('speaks the complete markdown source even after its sections are collapsed, then stops', async () => {
    const markdown = '## Visible section\n\nVisible copy.\n\n## Collapsed section\n\nThe complete hidden detail.';
    const streamMessageSpeech = vi.fn(async () => new ReadableStream<Uint8Array>());
    const stop = vi.fn();
    const player: SpeechPlayer = {
      prepare: vi.fn(async () => undefined),
      play: vi.fn(async () => new Promise<void>(() => undefined)),
      stop,
    };
    const api = { streamMessageSpeech } satisfies SpeechApi;
    render(
      <SpeechPlaybackProvider api={api} createPlayer={() => player}>
        <MessageBlock {...actions} collapseHeadings message={{
          ...baseMessage,
          id: 'message-agent-speech',
          authorType: 'agent',
          author: undefined,
          text: markdown,
        }} />
      </SpeechPlaybackProvider>,
    );
    for (const button of screen.getAllByRole('button', { name: 'Collapse section' })) {
      fireEvent.click(button);
    }
    expect(document.querySelectorAll('.markdown-collapse.is-collapsed')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Speak response' }));

    await waitFor(() => expect(streamMessageSpeech).toHaveBeenCalledWith(markdown, expect.any(AbortSignal)));
    const stopButton = screen.getByRole('button', { name: 'Stop speaking' });
    expect(stopButton).toHaveTextContent('Stop speaking');
    expect(stopButton.closest('.message-actions')).toHaveClass('is-speaking');

    fireEvent.click(stopButton);

    expect(stop).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Speak response' })).toBeVisible();
  });
});

describe('MessageBlock text context menu', () => {
  const write = vi.fn<(items: ClipboardItemStub[]) => Promise<void>>(async () => undefined);
  const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);

  class ClipboardItemStub {
    readonly items: Record<string, Blob>;
    constructor(items: Record<string, Blob>) {
      this.items = items;
    }
  }

  beforeEach(() => {
    write.mockReset();
    writeText.mockReset();
    shareText.mockReset().mockResolvedValue(undefined);
    showDefinitionForSelection.mockReset().mockResolvedValue(undefined);
    getRuntimeConfig.mockReset().mockResolvedValue({ platform: 'darwin' });
    reportTelemetryProductIntent.mockReset().mockResolvedValue(undefined);
    desktopServicesAvailable.mockReturnValue(true);
    vi.stubGlobal('ClipboardItem', ClipboardItemStub);
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { write, writeText },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const agent: Message = {
    ...baseMessage,
    id: 'message-agent-menu',
    authorType: 'agent',
    author: undefined,
    text: 'The **settled** answer.',
  };

  async function openBodyMenu(body: Element): Promise<void> {
    fireEvent.contextMenu(body);
    await screen.findByRole('menuitem', { name: /^Copy$/ });
  }

  it('keeps the body context menu open when the first heading streams in', async () => {
    const { container, rerender } = render(
      <MessageBlock {...actions} collapseHeadings message={{ ...agent, streaming: true }} />,
    );
    await openBodyMenu(container.querySelector('.markdown-body')!);
    rerender(
      <MessageBlock {...actions} collapseHeadings message={{
        ...agent,
        streaming: true,
        text: `${agent.text}\n\n## Details\n\nMore context.`,
      }} />,
    );
    expect(screen.getByRole('menuitem', { name: 'Copy as markdown' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Collapse section', hidden: true })).toBeInTheDocument();
  });

  it('copies formatted HTML of the whole assistant body when nothing is selected', async () => {
    const { container } = render(<MessageBlock {...actions} message={agent} />);
    await openBodyMenu(container.querySelector('.agent-message .markdown-body')!);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Copy$/ }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    const item = write.mock.calls[0]?.[0]?.[0];
    expect(item).toBeDefined();
    expect(await item!.items['text/html']!.text()).toContain('<strong>settled</strong>');
    expect(await item!.items['text/plain']!.text()).toContain('settled');
    expect(reportTelemetryProductIntent).toHaveBeenCalledWith({
      kind: 'content_copied', contentType: 'message_response', resourceType: 'message',
      resourceId: agent.id, workstreamId: agent.workstreamId,
    });
  });

  it('opens a cited resource\'s own menu over the message menu', async () => {
    const onSelect = vi.fn();
    const site = { id: 'market-map', title: 'Market map', resourceType: 'generated_site' };
    const citations = {
      open: vi.fn(),
      resolve: (resourceId: string) => (resourceId === site.id ? site : undefined),
      actions: () => [{ id: 'attach-to-channel', label: 'Attach to thread', onSelect }],
    };
    render(<MessageBlock {...actions} citations={citations}
      message={{ ...agent, text: 'Updated the site.\n\n![Market map](resource://market-map)\n' }} />);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Open Market map' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Attach to thread' }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menuitem', { name: /^Copy$/ })).toBeNull();
  });

  it('copies the stored markdown source from assistant and human bodies', async () => {
    const { container, rerender } = render(<MessageBlock {...actions} message={agent} />);
    await openBodyMenu(container.querySelector('.agent-message .markdown-body')!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy as markdown' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('The **settled** answer.'));

    rerender(<MessageBlock {...actions} currentUserId="user-adam" message={baseMessage} />);
    await openBodyMenu(screen.getByLabelText('Message from Adam').querySelector('.markdown-body')!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy as markdown' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(baseMessage.text));
  });

  it('toggles Speak and Stop speaking through the same voice mutex as the action row', async () => {
    const players: SpeechPlayer[] = [];
    const streamMessageSpeech = vi.fn(async () => new ReadableStream<Uint8Array>());
    const hanging = (): SpeechPlayer => {
      const player: SpeechPlayer = {
        prepare: vi.fn(async () => undefined),
        play: vi.fn(async () => new Promise<void>(() => undefined)),
        stop: vi.fn(),
      };
      players.push(player);
      return player;
    };
    const first: Message = { ...agent, id: 'message-speech-one', text: 'First answer.' };
    const second: Message = { ...agent, id: 'message-speech-two', text: 'Second answer.' };
    const { container } = render(
      <SpeechPlaybackProvider api={{ streamMessageSpeech }} createPlayer={hanging}>
        <MessageBlock {...actions} message={first} />
        <MessageBlock {...actions} message={second} />
      </SpeechPlaybackProvider>,
    );

    const articles = container.querySelectorAll('.agent-message');
    fireEvent.contextMenu(articles[0]!.querySelector('.markdown-body')!);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Speak response' }));
    await waitFor(() => expect(streamMessageSpeech).toHaveBeenCalledWith('First answer.', expect.any(AbortSignal)));
    expect(screen.getByRole('button', { name: 'Stop speaking' })).toBeVisible();

    fireEvent.contextMenu(articles[1]!.querySelector('.markdown-body')!);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Speak response' }));
    await waitFor(() => expect(streamMessageSpeech).toHaveBeenCalledWith('Second answer.', expect.any(AbortSignal)));
    expect(players[0]!.stop).toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: 'Speak response' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Stop speaking' }).closest('.message-block')).toHaveAttribute(
      'id',
      'message-message-speech-two',
    );
  });

  it('offers Look Up and Share on macOS desktop, and not without the bridge', async () => {
    const { container, rerender } = render(<MessageBlock {...actions} message={agent} />);
    await openBodyMenu(container.querySelector('.agent-message .markdown-body')!);
    await screen.findByRole('menuitem', { name: 'Look Up' });
    expect(screen.getByRole('menuitem', { name: 'Look Up' })).toHaveAttribute('data-disabled');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
    await waitFor(() => expect(shareText).toHaveBeenCalledWith('The settled answer.'));

    desktopServicesAvailable.mockReturnValue(false);
    rerender(<MessageBlock {...actions} message={agent} />);
    fireEvent.contextMenu(container.querySelector('.agent-message .markdown-body')!);
    expect(screen.queryByRole('menuitem', { name: 'Look Up' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Share' })).not.toBeInTheDocument();
  });

  it('does not put the menu on a glance or a still', () => {
    const { container, rerender } = render(<MarkdownBody glance telemetry={{ messageId: 'g', workstreamId: 'w' }}>{'Glance'}</MarkdownBody>);
    fireEvent.contextMenu(container.querySelector('.markdown-body')!);
    expect(screen.queryByRole('menuitem', { name: /^Copy$/ })).not.toBeInTheDocument();
    rerender(<MarkdownBody still telemetry={{ messageId: 's', workstreamId: 'w' }}>{'Still'}</MarkdownBody>);
    fireEvent.contextMenu(container.querySelector('.markdown-body')!);
    expect(screen.queryByRole('menuitem', { name: /^Copy$/ })).not.toBeInTheDocument();
  });

  it('hides Speak while an assistant turn is still streaming', async () => {
    const { container } = render(
      <SpeechPlaybackProvider api={{ streamMessageSpeech: vi.fn(async () => new ReadableStream<Uint8Array>()) }}>
        <MessageBlock {...actions} message={{ ...agent, streaming: true, text: 'Partial **answer**.' }} />
      </SpeechPlaybackProvider>,
    );
    await openBodyMenu(container.querySelector('.agent-message .markdown-body')!);
    expect(screen.queryByRole('menuitem', { name: 'Speak response' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /^Copy$/ })).toBeVisible();
  });

  it('names Speak on a human turn Speak, not Speak response', async () => {
    render(
      <SpeechPlaybackProvider api={{ streamMessageSpeech: vi.fn(async () => new ReadableStream<Uint8Array>()) }}>
        <MessageBlock {...actions} currentUserId="user-adam" message={baseMessage} />
      </SpeechPlaybackProvider>,
    );
    await openBodyMenu(screen.getByLabelText('Message from Adam').querySelector('.markdown-body')!);
    expect(screen.getByRole('menuitem', { name: /^Speak$/ })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Speak response' })).not.toBeInTheDocument();
  });
});

describe('MessageBlock action tooltips', () => {
  /** Radix positions a tooltip with a ResizeObserver, which jsdom does not implement. */
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
  });

  /**
   * Hover one control and read the box that opens. Radix keeps one tooltip open
   * at a time, so the next control's box replaces this one; nothing has to be
   * dismissed between them.
   */
  async function hoverTooltip(control: HTMLElement): Promise<HTMLElement> {
    fireEvent.pointerMove(control, { pointerType: 'mouse' });
    return screen.findByRole('tooltip');
  }

  it('gives every action in the agent’s row the sentence it is named by', async () => {
    const player: SpeechPlayer = {
      prepare: vi.fn(async () => undefined),
      play: vi.fn(async () => new Promise<void>(() => undefined)),
      stop: vi.fn(),
    };
    const { container } = render(
      <SpeechPlaybackProvider api={{ streamMessageSpeech: vi.fn(async () => new ReadableStream<Uint8Array>()) } satisfies SpeechApi} createPlayer={() => player}>
        <MessageBlock
          {...actions}
          message={{ ...baseMessage, id: 'message-agent-tips', authorType: 'agent', author: undefined, text: 'The settled answer.', transcriptTurnId: 'turn-7' }}
        />
      </SpeechPlaybackProvider>,
    );

    const row = container.querySelector('.message-actions');
    const controls = [...row!.querySelectorAll('button')];
    expect(controls.map((control) => control.textContent?.trim()))
      .toEqual(['Copy', 'Speak', 'Image', 'PDF']);

    for (const control of controls) {
      const sentence = control.getAttribute('aria-label');
      expect(await hoverTooltip(control)).toHaveTextContent(sentence!);
      // The words the pointer waits for are the words a screen reader is given —
      // as the control's name, and only as its name. An open tooltip that also
      // described the control would have it read the same sentence twice.
      expect(control).toHaveAccessibleName(sentence!);
      expect(control).not.toHaveAccessibleDescription();
    }
  });

});

describe('MessageBlock system rows', () => {
  const systemMessage = (id: string, text: string): Message => ({
    ...baseMessage,
    id,
    authorType: 'system',
    author: undefined,
    messageType: 'system',
    text,
  });

  /**
   * jsdom lays nothing out, so the clamp cannot cut a real block here. These
   * getters stand in for one, and they answer the way a real clamped block
   * does: `clientHeight` is the five-line cap until the clamp comes off, and
   * `scrollHeight` is the whole content throughout. Modelling the lifted clamp
   * rather than freezing two numbers is the point — it is the state in which a
   * block that measured itself would report that it fits.
   */
  function stubHeights(contentHeight: number): void {
    const clampHeight = 82;
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) { return this.hasAttribute('data-expanded') ? contentHeight : Math.min(contentHeight, clampHeight); },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => contentHeight });
  }

  afterEach(() => {
    for (const name of ['clientHeight', 'scrollHeight']) Reflect.deleteProperty(HTMLElement.prototype, name);
  });

  const openControl = (): HTMLElement => screen.getByRole('button', { name: 'Show this note in full' });
  const closeControl = (): HTMLElement => screen.getByRole('button', { name: 'Show less of this note' });

  it('leaves a one-line note alone', () => {
    stubHeights(20);

    render(<MessageBlock {...actions} message={systemMessage('message-woken', 'Rally woke this channel up as scheduled.')} />);

    expect(screen.getByText('Rally woke this channel up as scheduled.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders a row whose text never arrived without a control or a crash', () => {
    stubHeights(0);

    render(<MessageBlock {...actions} message={{ ...systemMessage('message-empty', ''), text: undefined }} />);

    // The transcript deep-links to a row by this id, so the rewrite from a bare
    // div to a component has to keep it on the outermost element.
    expect(document.getElementById('message-message-empty')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('clamps a run prompt, opens it, and closes it again', () => {
    stubHeights(1_640);
    const brief = 'You are writing the scheduled digest for Morgan Ellis in the Juno Labs organization.';

    render(<MessageBlock {...actions} message={systemMessage('message-brief', brief)} />);

    // Clamped, not truncated: the whole brief is in the document from the
    // start, so opening it needs no fetch and a find on the page reaches it.
    expect(screen.getByText(brief)).not.toHaveAttribute('data-expanded');
    expect(openControl()).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(openControl());

    // The open block no longer overflows anything, so the control survives on
    // the last measurement taken while the clamp was on. Were it to re-measure
    // here it would remove itself on the click that opened the text, leaving no
    // way back to five lines.
    expect(screen.getByText(brief)).toHaveAttribute('data-expanded', 'true');
    expect(closeControl()).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(closeControl());

    expect(screen.getByText(brief)).not.toHaveAttribute('data-expanded');
    expect(openControl()).toBeInTheDocument();
  });

  it('takes its open state from the caller when the caller keeps it', () => {
    // What a virtualizing transcript needs: the row is unmounted when it leaves
    // the window and mounted again on the way back, and it has to come back the
    // way the reader left it. Local state cannot survive that, and the
    // virtualizer holds the measured height across the gap either way — so a
    // row that returned closed would shrink under a cache that expects it open.
    stubHeights(1_640);
    const expanded = new Set<string>();
    const disclosure = { expanded, onToggle: (id: string) => { expanded.add(id); } };
    const message = systemMessage('message-kept', 'An automation run prompt of some length');

    const { unmount } = render(<MessageBlock {...actions} message={message} rowDisclosure={disclosure} />);
    fireEvent.click(openControl());
    expect(expanded.has('message-kept')).toBe(true);
    unmount();

    render(<MessageBlock {...actions} message={message} rowDisclosure={disclosure} />);

    expect(screen.getByText('An automation run prompt of some length')).toHaveAttribute('data-expanded', 'true');
    expect(closeControl()).toBeInTheDocument();
  });
});

describe('MessageBlock tool rows', () => {
  const toolMessage = (id: string, toolEvent: NonNullable<Message['toolEvent']>): Message => ({
    ...baseMessage,
    id,
    authorType: 'agent',
    author: undefined,
    messageType: 'tool_event',
    text: undefined,
    toolEvent,
  });

  it('attributes a connector row to exactly one plugin', () => {
    render(<MessageBlock {...actions} message={toolMessage('message-connector', {
      id: 'tool-connector',
      name: 'Reviewed Google Drive · Work',
      summary: 'Found the authorized Drive folder',
      status: 'completed',
      plugin: { pluginId: 'plugin_google_2', displayName: 'Google Drive · Work', icon: 'brand-google-drive' },
    })} />);

    expect(screen.getByRole('img', { name: 'Plugin: Google Drive · Work' })).toBeVisible();
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });

  it('leaves a web research row unattributed', () => {
    render(<MessageBlock {...actions} message={toolMessage('message-web', {
      id: 'tool-web',
      name: 'Searched the public web',
      summary: 'Web search completed',
      status: 'completed',
    })} />);

    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('Searched the public web')).toBeVisible();
  });
});

describe('MessageBlock plugin activity rows', () => {
  // Most rows use the default phrasing, so the helper supplies it and a case
  // that cares about wording overrides it explicitly.
  const pluginRow = (
    id: string,
    pluginActivity: Omit<NonNullable<Message['pluginActivity']>, 'activeVerb' | 'completedVerb'>
      & Partial<Pick<NonNullable<Message['pluginActivity']>, 'activeVerb' | 'completedVerb'>>,
  ): Message => ({
    ...baseMessage,
    id,
    authorType: 'agent',
    author: undefined,
    messageType: 'plugin_activity',
    text: undefined,
    pluginActivity: {
      activeVerb: `${pluginActivity.name} is working`,
      completedVerb: `${pluginActivity.name} worked`,
      ...pluginActivity,
    },
  });

  it('names the plugin rather than the calls it made, and pulses its mark while it works', () => {
    const { container } = render(<MessageBlock {...actions} message={pluginRow('message-slack', {
      groupKey: 'name:Slack', name: 'Slack', icon: 'slack', active: true, durationMs: 242_000,
    })} />);

    expect(screen.getByText('Slack is working for 4m 02s')).toBeVisible();
    // Stable while the number ticks; the elapsed time is not read aloud.
    expect(screen.getByRole('status')).toHaveAccessibleName('Slack is working');
    const mark = screen.getByRole('img', { name: 'Plugin: Slack' });
    expect(mark).toHaveClass('plugin-face-active');
    // The mark replaces the spinner rather than joining it.
    expect(container.querySelector('.agent-work-timing-orb')).toBeNull();
  });

  it('settles to the past tense with a still mark once the plugin is done', () => {
    render(<MessageBlock {...actions} message={pluginRow('message-slack-done', {
      groupKey: 'name:Slack', name: 'Slack', icon: 'slack', active: false, durationMs: 302_000,
    })} />);

    expect(screen.getByText('Slack worked for 5m 02s')).toBeVisible();
    expect(screen.getByRole('img', { name: 'Plugin: Slack' })).not.toHaveClass('plugin-face-active');
  });

  it('draws a company mark in the row\'s own colour, as real markup', () => {
    // The mark is a React component, so nothing is injected as HTML, and the
    // monochrome variant paints in `currentColor` — which is what keeps ten
    // companies legible on four grounds without per-theme artwork.
    const { container } = render(<MessageBlock {...actions} message={pluginRow('message-granola', {
      groupKey: 'name:Granola', name: 'Granola', icon: 'granola', active: false, durationMs: 3_000,
    })} />);

    const mark = container.querySelector('.plugin-face-mark.connector-mark');
    expect(mark?.querySelector('svg')).toBeTruthy();
    expect(mark?.innerHTML).not.toContain('data:image/svg+xml');
  });

  it('gives the virtual groups their own names and marks', () => {
    render(<MessageBlock {...actions} message={pluginRow('message-rally', {
      groupKey: 'rally', name: 'Rally', icon: 'rally', active: false, durationMs: 4_000,
    })} />);

    expect(screen.getByText('Rally worked for 4s')).toBeVisible();
    expect(screen.getByRole('img', { name: 'Plugin: Rally' })).toBeVisible();
  });

  it('draws multimodal generation with Tabler\'s image-generation glyph', () => {
    const { container } = render(<MessageBlock {...actions} message={pluginRow('message-multimodal', {
      groupKey: 'name:Multimodal generation',
      name: 'Multimodal generation',
      icon: 'image-generation',
      active: true,
      durationMs: 6_000,
    })} />);

    expect(screen.getByText('Multimodal generation is working for 6s')).toBeVisible();
    expect(container.querySelector('svg.tabler-icon-image-generation')).toBeVisible();
    expect(container.querySelector('svg.tabler-icon-plug')).toBeNull();
  });

  it('draws automations with Tabler\'s keyframes glyph', () => {
    const { container } = render(<MessageBlock {...actions} message={pluginRow('message-automations', {
      groupKey: 'name:Automations',
      name: 'Automations',
      icon: 'automations',
      completedVerb: 'Used Automations',
      active: false,
      durationMs: 5_000,
    })} />);

    expect(screen.getByText('Used Automations for 5s')).toBeVisible();
    expect(container.querySelector('svg.tabler-icon-keyframes')).toBeVisible();
    expect(container.querySelector('svg.tabler-icon-plug')).toBeNull();
  });
});

describe('MessageBlock work accordion', () => {
  const row = (id: string, over: Partial<Message>): Message => ({
    ...baseMessage, id, authorType: 'agent', author: undefined, text: undefined, ...over,
  });
  const accordion = (over: Partial<NonNullable<Message['workAccordion']>> = {}): Message => row(
    'thought-one:work-accordion',
    {
      messageType: 'work_accordion',
      attentionSequenceNumber: null,
      workAccordion: {
        durationMs: 2_477_000,
        rows: [
          row('thought-one', {
            messageType: 'thought',
            thoughtEvent: {
              status: 'completed', durationMs: 50_000,
              activeVerb: 'thinking', completedVerb: 'thought',
            },
          }),
          row('plugin-web', {
            messageType: 'plugin_activity',
            pluginActivity: {
              groupKey: 'name:Web', name: 'Web', icon: 'web', active: false, durationMs: 7_000,
              activeVerb: 'Using Web', completedVerb: 'Used Web',
            },
          }),
        ],
        ...over,
      },
    },
  );

  it('shows the run\'s total closed, and the rows it stands for when opened', () => {
    render(<MessageBlock {...actions} message={accordion()} />);

    const toggle = screen.getByRole('button', { name: 'Worked for 41m 17s' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // Closed is closed: the receipt is one line, not one line plus the rows.
    expect(screen.queryByText('Thought for 50s')).toBeNull();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // Each row keeps the wording and the mark it had in the feed, because the
    // drawer draws them through the same components.
    expect(screen.getByText('Thought for 50s')).toBeVisible();
    expect(screen.getByText('Used Web for 7s')).toBeVisible();
    expect(screen.getByRole('img', { name: 'Plugin: Web' })).toBeVisible();

    fireEvent.click(toggle);
    expect(screen.queryByText('Used Web for 7s')).toBeNull();
  });

  it('says a run it could not time worked, rather than printing a total it does not have', () => {
    render(<MessageBlock {...actions} message={accordion({ durationMs: null })} />);
    expect(screen.getByRole('button', { name: 'Worked' })).toBeInTheDocument();
  });

  it('reports a recovered total as an upper bound', () => {
    render(<MessageBlock {...actions} message={accordion({ timingAccuracy: 'upper_bound' })} />);
    expect(screen.getByRole('button', { name: 'Worked for at most 41m 17s' })).toBeInTheDocument();
  });

  it('takes its open state from the caller when the caller keeps it', () => {
    // The same requirement the clamped system row has, and the reason it is one
    // set: this row grows by a run's worth of timing rows when opened, and a
    // virtualized row that scrolls away open and returns closed leaves the size
    // cache expecting the taller one.
    const expanded = new Set<string>();
    const disclosure = { expanded, onToggle: (id: string) => { expanded.add(id); } };
    const message = accordion();

    const { unmount } = render(<MessageBlock {...actions} message={message} rowDisclosure={disclosure} />);
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 41m 17s' }));
    expect(expanded.has('thought-one:work-accordion')).toBe(true);
    unmount();

    render(<MessageBlock {...actions} message={message} rowDisclosure={disclosure} />);

    expect(screen.getByRole('button', { name: 'Worked for 41m 17s' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Used Web for 7s')).toBeVisible();
  });
});

describe('splitStreamingMarkdown', () => {
  it('cuts settled segments at blank-line boundaries and reassembles losslessly', () => {
    // The cut before the final line is deferred until that line completes —
    // an arriving line's classification can change as it grows — so the last
    // settled block travels with the tail until a newline lands after it.
    const source = 'First paragraph.\n\n## A heading\n\nStill growing tail';
    const { settled, tail } = splitStreamingMarkdown(source);
    expect(settled).toEqual(['First paragraph.\n\n']);
    expect(tail).toBe('## A heading\n\nStill growing tail');
    expect(settled.join('') + tail).toBe(source);
    const grown = splitStreamingMarkdown(`${source}\nmore\n`);
    expect(grown.settled).toEqual(['First paragraph.\n\n', '## A heading\n\n']);
  });

  it('never cuts inside a code fence, whatever the fence contains', () => {
    const source = 'Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter the fence\n\nNext';
    const { settled, tail } = splitStreamingMarkdown(source);
    expect(settled).toEqual(['Intro.\n\n', '```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n']);
    expect(tail).toBe('After the fence\n\nNext');
    expect(settled.join('') + tail).toBe(source);
  });

  it('keeps an unclosed fence in the tail', () => {
    const source = 'Intro.\n\n```ts\nconst a = 1;\n\nstill inside';
    const { settled, tail } = splitStreamingMarkdown(source);
    expect(settled).toEqual(['Intro.\n\n']);
    expect(tail).toBe('```ts\nconst a = 1;\n\nstill inside');
  });

  it('does not cut before a blockquote or indented continuation across a blank line', () => {
    const source = 'Start.\n\n> quoted\n\n  continued at item depth\n\nA new paragraph\n\nNext';
    const { settled, tail } = splitStreamingMarkdown(source);
    expect(settled).toEqual(['Start.\n\n> quoted\n\n  continued at item depth\n\n']);
    expect(tail).toBe('A new paragraph\n\nNext');
    expect(settled.join('') + tail).toBe(source);
  });

  it('settles a loose list item by item', () => {
    // A blank line does not end a list, but the next same-marker item is a
    // boundary the previous item cannot extend across. Without these cuts a
    // list-dominant reply produces no settled segments at all and re-parses
    // whole on every commit.
    const source = 'The plan:\n\n- one\n\n- two\n\n- three\n\nAfter\n\nNext';
    const { settled, tail } = splitStreamingMarkdown(source);
    expect(settled).toEqual(['The plan:\n\n', '- one\n\n', '- two\n\n', '- three\n\n']);
    expect(tail).toBe('After\n\nNext');
    expect(settled.join('') + tail).toBe(source);
  });

  it('settles a tight list item by item', () => {
    const source = '1. first\n2. second\n3. third\n4. fourth\n';
    const { settled, tail } = splitStreamingMarkdown(source);
    expect(settled).toEqual(['1. first\n', '2. second\n', '3. third\n']);
    expect(tail).toBe('4. fourth\n');
    expect(settled.join('') + tail).toBe(source);
  });

  it('keeps nested items and continuation paragraphs with their parent item', () => {
    const source = '- parent\n  - child\n\n  continuation of parent\n- sibling\nend\n';
    const { settled, tail } = splitStreamingMarkdown(source);
    expect(settled).toEqual(['- parent\n  - child\n\n  continuation of parent\n']);
    expect(tail).toBe('- sibling\nend\n');
    expect(settled.join('') + tail).toBe(source);
  });

  it('is prefix-stable as the source grows, marker-by-marker arrival included', () => {
    // A bare `1` is a paragraph until the `.` lands and makes it a list item.
    // Cuts are decided only at complete lines, so the classification flip
    // cannot un-settle anything: every earlier split is a prefix of every
    // later one, character by character.
    const grown = 'A paragraph.\n\nAnother one.\n\n1. item\n\n2. item two\n\nDone.\n';
    for (let end = 1; end < grown.length; end += 1) {
      const before = splitStreamingMarkdown(grown.slice(0, end)).settled;
      const after = splitStreamingMarkdown(grown.slice(0, end + 1)).settled;
      expect(after.slice(0, before.length)).toEqual(before);
    }
  });
});

describe('MarkdownBody streaming mode', () => {
  it('renders the same visible content streaming as settled', () => {
    const markdown = 'A paragraph with **bold**.\n\n```ts\nconst a = 1;\n```\n\nA middle paragraph.\n\nA tail paragraph';
    const settled = render(<MarkdownBody>{markdown}</MarkdownBody>);
    const settledBody = settled.container.querySelector('.markdown-body')!;
    // Compared block by block: react-markdown separates top-level blocks with
    // newline text nodes and a segment boundary drops one, which is invisible
    // in laid-out HTML — blocks are their own boxes — but changes the joined
    // textContent. The block elements and their text must match exactly.
    const blocks = (root: Element): { tag: string; text: string | null }[] =>
      [...root.children].map((child) => ({ tag: child.tagName, text: child.textContent }));
    const settledBlocks = blocks(settledBody);
    settled.unmount();
    const streaming = render(<MarkdownBody streaming>{markdown}</MarkdownBody>);
    const streamingBody = streaming.container.querySelector('.markdown-body')!;
    expect(blocks(streamingBody)).toEqual(settledBlocks);
    // The split really happened: the body holds more than one rendered chunk.
    expect(streamingBody.querySelectorAll('p, pre').length).toBeGreaterThan(2);
  });

  it('streams a list as per-item lists carrying the same items, and heals when settled', () => {
    // The documented approximation: while streaming, each settled list item is
    // its own single-item list (ordered numbering survives via `start`); the
    // settled render joins them back into one list.
    const markdown = 'The plan:\n\n1. first\n\n2. second\n\n3. third\n\nAfter.\n';
    const streaming = render(<MarkdownBody streaming>{markdown}</MarkdownBody>);
    const streamingBody = streaming.container.querySelector('.markdown-body')!;
    const streamingItems = [...streamingBody.querySelectorAll('li')].map((item) => item.textContent?.trim());
    expect(streamingItems).toEqual(['first', 'second', 'third']);
    expect(streamingBody.querySelectorAll('ol').length).toBeGreaterThan(1);
    expect([...streamingBody.querySelectorAll('ol')].at(-1)?.getAttribute('start')).toBe('3');
    streaming.unmount();
    const settledView = render(<MarkdownBody>{markdown}</MarkdownBody>);
    const settledBody = settledView.container.querySelector('.markdown-body')!;
    expect([...settledBody.querySelectorAll('li')].map((item) => item.textContent?.trim()))
      .toEqual(['first', 'second', 'third']);
    expect(settledBody.querySelectorAll('ol')).toHaveLength(1);
  });
});

describe('MarkdownBody heading collapse', () => {
  const markdown = [
    'Lead paragraph.',
    '',
    '## Alpha',
    '',
    'First section body that is long enough to preview.',
    '',
    '### Nested',
    '',
    'This nested heading must not be its own accordion.',
    '',
    '## Beta',
    '',
    'Second section body.',
    '',
  ].join('\n');

  it('does not collapse headings when the renderer has not opted into heading collapse', () => {
    const { container } = render(<MarkdownBody>{markdown}</MarkdownBody>);
    expect(container.querySelector('.markdown-collapse')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Collapse section' })).not.toBeInTheDocument();
  });

  it('opens every h2 by default when enabled and leaves a nested h3 without a chevron', () => {
    const { container } = render(<MarkdownBody collapseHeadings>{markdown}</MarkdownBody>);
    const sections = container.querySelectorAll('.markdown-collapse');
    expect(sections).toHaveLength(2);
    expect([...sections].every((section) => section.classList.contains('is-expanded'))).toBe(true);
    expect(screen.getAllByRole('button', { name: 'Collapse section' })).toHaveLength(2);
    const nested = container.querySelector('h3');
    expect(nested).toHaveTextContent('Nested');
    expect(nested).not.toHaveClass('markdown-collapse-heading');
    expect(nested?.querySelector('.markdown-collapse-chevron')).toBeNull();
    expect(sections[0]!.querySelector('.markdown-collapse-body')).not.toHaveAttribute('aria-hidden');
  });

  it('toggles a section from the heading and from the chevron', () => {
    const { container } = render(<MarkdownBody collapseHeadings>{markdown}</MarkdownBody>);
    const [first, second] = container.querySelectorAll('.markdown-collapse');
    fireEvent.click(screen.getAllByRole('button', { name: 'Collapse section' })[0]!);
    expect(first).toHaveClass('is-collapsed');
    expect(second).toHaveClass('is-expanded');
    fireEvent.click(container.querySelector('h2')!);
    expect(first).toHaveClass('is-expanded');
  });

  it('does not toggle a section when the heading text is selected', () => {
    const { container } = render(<MarkdownBody collapseHeadings>{markdown}</MarkdownBody>);
    const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection);
    fireEvent.click(container.querySelector('h2')!);
    expect(container.querySelector('.markdown-collapse')).toHaveClass('is-expanded');
    selection.mockRestore();
  });

  it('opens a collapsed section when its faded preview is clicked, with no inverse on an open one', () => {
    const { container } = render(<MarkdownBody collapseHeadings>{markdown}</MarkdownBody>);
    const [first] = container.querySelectorAll('.markdown-collapse');
    fireEvent.click(screen.getAllByRole('button', { name: 'Collapse section' })[0]!);
    expect(first).toHaveClass('is-collapsed');

    // Dispatched at the section, which is where the click lands in a real
    // window: the collapsed body is inert, so it is not a hit target. Clicking
    // the body element here would pass even with the handler moved onto it.
    const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection);
    fireEvent.click(first!);
    expect(first).toHaveClass('is-collapsed');
    selection.mockRestore();

    fireEvent.click(first!);
    expect(first).toHaveClass('is-expanded');
    // No inverse: a click inside an open body belongs to the text it landed on.
    fireEvent.click(first!.querySelector('.markdown-collapse-body p')!);
    expect(first).toHaveClass('is-expanded');
  });

  it('follows a link in a collapsed heading without opening the section', () => {
    const { container } = render(
      <MarkdownBody collapseHeadings>{'## See [the note](https://example.com/note)\n\nBody copy.\n'}</MarkdownBody>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Collapse section' }));
    const section = container.querySelector('.markdown-collapse');
    expect(section).toHaveClass('is-collapsed');
    // The heading declines to toggle on a link click; the section must not
    // expand on the same click as it bubbles past.
    fireEvent.click(screen.getByRole('link', { name: 'the note' }));
    expect(section).toHaveClass('is-collapsed');
  });

  it('resolves a reference-style link whose definition lives under a later heading', () => {
    const { container } = render(
      <MarkdownBody collapseHeadings>
        {['## Claims', '', 'See [the note][ref].', '', '## Sources', '', '[ref]: https://example.com/note', ''].join('\n')}
      </MarkdownBody>,
    );
    const link = [...container.querySelectorAll('a')].find((anchor) => anchor.getAttribute('href') === 'https://example.com/note');
    expect(link).toHaveTextContent('the note');
  });

  it('does not collapse a glance or a still', () => {
    const glance = render(<MarkdownBody collapseHeadings glance>{markdown}</MarkdownBody>);
    expect(glance.container.querySelector('.markdown-collapse')).toBeNull();
    glance.unmount();
    const still = render(<MarkdownBody collapseHeadings still>{markdown}</MarkdownBody>);
    expect(still.container.querySelector('.markdown-collapse')).toBeNull();
    expect(still.container.querySelector('h2')).toHaveTextContent('Alpha');
  });

  it('keeps a collapsed section closed while a later heading streams in open', () => {
    const first = '## Alpha\n\nFirst section body.\n';
    const { container, rerender } = render(<MarkdownBody collapseHeadings streaming>{first}</MarkdownBody>);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse section' }));
    expect(container.querySelector('.markdown-collapse')).toHaveClass('is-collapsed');
    rerender(<MarkdownBody collapseHeadings streaming>{`${first}\n## Beta\n\nSecond section body.\n`}</MarkdownBody>);
    const sections = container.querySelectorAll('.markdown-collapse');
    expect(sections).toHaveLength(2);
    expect(sections[0]).toHaveClass('is-collapsed');
    expect(sections[1]).toHaveClass('is-expanded');
  });
});

describe('MessageBlock heading collapse control', () => {
  it('wires individual section toggles through the message', () => {
    const message: Message = {
      ...baseMessage,
      id: 'agent-one',
      authorType: 'agent',
      author: undefined,
      text: '## Alpha\n\nFirst.\n\n## Beta\n\nSecond.\n',
      workSummary: { durationMs: 83_000 },
    };
    const { container } = render(<MessageBlock {...actions} collapseHeadings message={message} />);
    expect(screen.getByText('Worked for 1m 23s')).toBeInTheDocument();
    expect(container.querySelectorAll('.markdown-collapse.is-expanded')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Collapse section' })[0]!);
    expect(container.querySelectorAll('.markdown-collapse.is-collapsed')).toHaveLength(1);
    expect(container.querySelectorAll('.markdown-collapse.is-expanded')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Expand section' }));
    expect(container.querySelectorAll('.markdown-collapse.is-expanded')).toHaveLength(2);
  });

});

describe('a Sidekick result in the room', () => {
  const activation = {
    ...baseMessage,
    id: 'message-activation',
    // Appended by Rally on the automation's behalf, so it carries a machine
    // author; what makes it an activation is the type, and the renderer has to
    // agree with that rather than with the author.
    authorType: 'system' as const,
    author: undefined,
    messageType: 'automation_activation' as const,
    text: '## Monday agenda\n\nTwo candidates reached final round.',
  };

  it('renders as an ordinary authored message, named Sidekick', () => {
    render(<MessageBlock {...actions} collapseHeadings message={activation} />);

    // The generic label is the fallback: this row carries no parsed activation,
    // so there is no Sidekick name to put in the author slot.
    const article = screen.getByRole('article', { name: 'Result from Sidekick' });
    expect(article).toHaveClass('message-block', 'agent-message');
    expect(article.querySelector('.message-author')?.textContent).toBe('Sidekick');
    // Not "Rally": the room is being told what an automation found, and the
    // name in the author slot is the whole of what marks it as one.
    expect(article.textContent).not.toContain('Rally');
  });

  it('names the Sidekick that delivered it, and falls back when the row will not parse', () => {
    render(<MessageBlock {...actions} collapseHeadings message={{
      ...activation,
      automationActivation: {
        automationId: '00000000-0000-7000-8000-0000000000aa',
        automationName: 'Refresh Avalon Open Pull Requests Dashboard',
      },
    }} />);

    // The name frozen into the row at delivery, not the generic label: a reader
    // scanning a busy room needs to know which Sidekick is talking.
    const article = screen.getByRole('article', {
      name: 'Result from Refresh Avalon Open Pull Requests Dashboard',
    });
    expect(article.querySelector('.message-author')?.textContent)
      .toBe('Refresh Avalon Open Pull Requests Dashboard');
    expect(article.textContent).not.toContain('Rally');
  });

  it("draws a run's row in its Sidekick's conversation collapsed, opening into the run", () => {
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/sidekicks/00000000-0000-7000-8000-0000000000aa']}><MessageBlock {...actions} collapseHeadings message={{
      ...activation,
      automationActivation: {
        automationId: '00000000-0000-7000-8000-0000000000aa',
        automationName: 'Incident triage',
        runId: '00000000-0000-7000-8000-0000000000bb',
        trigger: 'external_event',
        run: { state: 'completed', stepCount: 4, reply: 'Should the update go to #status or the status page?' },
      },
    }} /></MemoryRouter></QueryClientProvider>);

    const row = screen.getByRole('article', { name: 'Incident triage run' });
    expect(row.querySelector('.sidekick-run-row-summary')).toHaveTextContent('Run · Event · Done · 4 steps');
    // Collapsed, the reply is a preview; the run's own work stays in its conversation.
    expect(row.querySelector('.sidekick-run-row-preview')).toHaveTextContent('Should the update go to #status or the status page?');
    expect(within(row).getByRole('link', { name: 'Open run', hidden: true }))
      .toHaveAttribute('href', '/sidekicks/00000000-0000-7000-8000-0000000000aa?run=00000000-0000-7000-8000-0000000000bb');
    expect(row.querySelector('.message-author')).toBeNull();
  });

  it('gets the feed treatment every other message gets', () => {
    const { container } = render(
      <MessageBlock {...actions} collapseHeadings message={activation} />,
    );

    // Headings fold, exactly as an assistant answer's do. An activation is a
    // message, not a row kind with rules of its own.
    expect(container.querySelectorAll('.markdown-collapse')).toHaveLength(1);
    expect(screen.getByText('Two candidates reached final round.')).toBeVisible();
    expect(container.querySelector('.transcript-event')).toBeNull();
  });
});

describe('the card proposing an automation drafted in this room', () => {
  const proposal = {
    ...baseMessage,
    id: 'message-draft',
    authorType: 'system' as const,
    author: undefined,
    messageType: 'system' as const,
    text: 'Proposed an automation: Weekly changelog.',
    draftProposed: {
      automationId: 'automation-7',
      automationName: 'Weekly changelog',
      description: 'Summarize what shipped each week.',
      triggerSummaries: ['Every Monday at 9:00 AM'],
      suggestedScope: 'workspace' as const,
      ready: true,
    },
  };

  it('shows what it would create rather than describing it', () => {
    render(<MessageBlock {...actions} message={proposal} />);

    const group = screen.getByRole('group');
    expect(group.textContent).toContain('Weekly changelog');
    expect(group.textContent).toContain('Summarize what shipped each week.');
    // The triggers are the decision. A card that said "runs on a schedule"
    // would leave somebody accepting a schedule they never saw.
    expect(within(group).getByRole('list', { name: 'Triggers' }).textContent)
      .toContain('Every Monday at 9:00 AM');
  });

  it('says who will be able to manage it, which acceptance freezes', () => {
    render(<MessageBlock {...actions} message={proposal} />);
    expect(screen.getByRole('group').textContent).toContain('The organization can manage it');

    const personal = { ...proposal, draftProposed: { ...proposal.draftProposed, suggestedScope: 'personal' as const } };
    const { unmount } = render(<MessageBlock {...actions} message={personal} />);
    expect(screen.getAllByRole('group').at(-1)?.textContent).toContain('You can manage it');
    unmount();
  });

  it('creates the automation it names', () => {
    const onAcceptDraft = vi.fn();
    render(<MessageBlock {...actions} message={proposal} onAcceptDraft={onAcceptDraft} />);

    fireEvent.click(screen.getByRole('button', { name: 'Create this Sidekick' }));

    expect(onAcceptDraft).toHaveBeenCalledExactlyOnceWith('automation-7');
  });

  it('shows an acceptance failure only on the proposal that failed', () => {
    const { rerender } = render(
      <MessageBlock {...actions} acceptDraftFailureFor="automation-other" message={proposal} />,
    );
    expect(screen.queryByText('That Sidekick couldn’t be created. Try again.')).not.toBeInTheDocument();

    rerender(<MessageBlock {...actions} acceptDraftFailureFor="automation-7" message={proposal} />);
    expect(screen.getByText('That Sidekick couldn’t be created. Try again.')).toBeVisible();
  });

  it('links to the automation, where the draft is reviewed and applied', () => {
    render(<MessageBlock {...actions} message={proposal} />);

    // A hash link rather than a router link: the card also renders on
    // surfaces that mount no router, and the app routes by hash.
    expect(screen.getByRole('link', { name: 'Open Sidekick' }))
      .toHaveAttribute('href', '#/automations/automation-7');
  });

  it('offers no accept while the agent is still asking', () => {
    // Accepting an unfinished draft freezes the gap the agent is asking about,
    // so the card says what is happening and offers nothing to press.
    render(
      <MessageBlock
        {...actions}
        message={{ ...proposal, draftProposed: { ...proposal.draftProposed, ready: false } }}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Create this Sidekick' })).toBeNull();
    expect(screen.getByRole('group').textContent).toContain('Still being drafted');
  });
});

