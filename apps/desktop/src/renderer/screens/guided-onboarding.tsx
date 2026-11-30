import { ConversationAdmissionProvider } from '../lib/conversation-admission';
import { AccountProfileEditor, nameInitials } from '../lib/account-profile-editor';
import { settings } from '../settings/registry';
import { SettingLabel } from '../settings/setting-label';
import { MemberPresentationContext } from '../lib/member-presentation';
import { useOpenLanding } from '../lib/landing';
import { createContext, useCallback, useContext, useEffect, useRef, useState, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { PERSONAL_COLOR_KEYS, personalColorKey, type AccountOnboarding, type ConnectorConnectionCardInput, type OnboardingJourney, type PersonalPresentation } from '@rally/contracts';
import { Button, ErrorNotice, RallyMark } from '../components/primitives';
import { PersonalAvatar, personalColor, personalColorInk } from '../components/personal-avatar';
import { useAppSession } from '../lib/app-session';
import { accountOnboardingQueryKey } from '../lib/account-onboarding-query';
import { useOptionalCollaborationSession, useShellCapabilities } from '../lib/collaboration-session';
import { ApiError } from '../lib/api';
import { connectorScopeStates } from '../lib/connector-presentation';
import { ConnectorConnectionCard, ConnectorConnectionsProvider } from '../components/connector-mentions';
import { useWorkspaceMembers } from '../lib/workspace-members';
import type { Workspace } from '../lib/types';
import { CanvasTemplateCard } from '../components/canvas-template-picker';
import { CANVAS_TEMPLATES } from '../lib/canvas-templates';
import { useCreateCanvas } from '../lib/canvases';
import { InviteEmailField, failuresNotice, inviteEmailsProblem, inviteMembers, unemailedNotice, useInviteEmails } from '../components/invite-emails';

const AccountLoadingContext = createContext(false);
const ProfileEditorContext = createContext<AccountProfileEditor | null>(null);
const AccountContext = createContext<AccountOnboarding | null>(null);
export function useOnboardingAccount(): AccountOnboarding | null { return useContext(AccountContext); }

export function AccountOnboardingGate({ children, onRecoveryReady }: { children: ReactNode; onRecoveryReady?: () => void }): React.JSX.Element {
  const { api, session, signOut, updateCurrentUserName, getAccountOnboarding, updateAccountOnboarding } = useAppSession();
  const { guest } = useShellCapabilities();
  // Account onboarding and the profile it carries belong to the signed-in
  // account. On a support session that is the Rally staff member, not the
  // person on screen, so none of it is read, shown or written there
  // (`docs/impersonation.md`).
  const supportSession = Boolean(session?.impersonator);
  const members = useWorkspaceMembers(api, { enabled: Boolean(session?.workspace) });
  const account = useQuery({ queryKey: accountOnboardingQueryKey(session?.user.email),
    queryFn: () => getAccountOnboarding(), enabled: Boolean(session) && !supportSession, refetchOnWindowFocus: 'always' });
  const queryClient = useQueryClient();
  const editor = useMemo(() => new AccountProfileEditor('',
    (input) => updateAccountOnboarding(input),
    () => getAccountOnboarding(),
    (saved) => {
      queryClient.setQueryData(accountOnboardingQueryKey(session?.user.email), saved);
      void queryClient.invalidateQueries({ queryKey: ['workspace-members'] });
      void queryClient.invalidateQueries({ queryKey: ['workspace'] });
    }), [getAccountOnboarding, queryClient, session?.user.email, updateAccountOnboarding]);
  // Pane navigation keeps this gate mounted; sign-out retires the old writer
  // before queued writes could use a different account's desktop credential.
  useEffect(() => { editor.start(); return () => editor.stop(); }, [editor]);
  useEffect(() => { if (account.data) editor.refresh(account.data, session?.user.name); }, [account.data, editor, session?.user.name]);
  const profileState = useSyncExternalStore(editor.subscribe, editor.getSnapshot);
  const profile = profileState.profile;
  const hasPresentation = Boolean(account.data?.presentation || profileState.saving || profileState.error);
  const presentations = useMemo(() => {
    const result = new Map((members.data ?? []).flatMap((member) => member.presentation ? [[member.id, member.presentation] as const] : []));
    if (session?.user.id && hasPresentation) result.set(session.user.id, { ...profile, revision: account.data?.revision ?? 0 });
    return result;
  }, [members.data, session?.user.id, hasPresentation, profile, account.data?.revision]);
  useEffect(() => {
    const root = document.documentElement;
    if (session && (account.data?.presentation || profileState.saving || profileState.error)) root.dataset['personalColor'] = profileState.profile.color;
    else delete root.dataset['personalColor'];
    if (profileState.profile.displayName?.trim()) updateCurrentUserName?.(profileState.profile.displayName.trim());
    return () => { delete root.dataset['personalColor']; };
  }, [account.data?.presentation, profileState, session, updateCurrentUserName]);
  useEffect(() => { if (!session?.workspace && !account.data && account.error) onRecoveryReady?.(); }, [session?.workspace, account.data, account.error, onRecoveryReady]);
  if (!session) return <>{children}</>;
  // A restored workspace can open while identity-owned details load. Keep the
  // providers in place so a background result does not remount its socket/feed.
  // Accounts without a workspace still record their introduction before setup.
  if (!session.workspace && !account.data) {
    if (account.error) return <OnboardingPage title="Let's pick up where you left off" footer={<><Button onClick={() => void account.refetch()}>Retry</Button><Button onClick={() => void signOut()}>Sign out</Button></>}><ErrorNotice occurrence={account.error}>{account.error.message}</ErrorNotice></OnboardingPage>;
    return <OnboardingPage title="Opening Rally"><RallyMark /></OnboardingPage>;
  }
  return <MemberPresentationContext.Provider value={presentations}><AccountContext.Provider value={account.data ?? null}><ProfileEditorContext.Provider value={account.data ? editor : null}><AccountLoadingContext.Provider value={!supportSession && (account.isPending || account.isFetching)}><ConversationAdmissionProvider allowed={guest || supportSession || Boolean(account.data ? !account.data.eligible || account.data.introduced : account.error)}>{!guest && account.data?.eligible && !account.data.introduced ? <RecordIntroduction onRecoveryReady={onRecoveryReady} /> : children}</ConversationAdmissionProvider></AccountLoadingContext.Provider></ProfileEditorContext.Provider></AccountContext.Provider></MemberPresentationContext.Provider>;
}

export function OnboardingPage({ title, subtitle, children, footer }: { title: string; subtitle?: string | readonly string[]; children: ReactNode; footer?: ReactNode }): React.JSX.Element {
  return <main className="guided-onboarding window-drag">
    <section className="guided-page window-no-drag" aria-label={title}>
      <header><h1>{title}</h1>{(typeof subtitle === 'string' ? [subtitle] : subtitle ?? []).map((paragraph) => <p key={paragraph}>{paragraph}</p>)}</header>
      <div className="guided-content">{children}</div>
      {footer && <footer className="guided-footer">{footer}</footer>}
    </section>
  </main>;
}

// Rally no longer shows introduction screens, but signup completion still
// waits on `introduced`, so a new account records it on arrival.
function RecordIntroduction({ onRecoveryReady }: { onRecoveryReady?: (() => void) | undefined }): React.JSX.Element {
  const account = useOnboardingAccount()!;
  const { updateAccountOnboarding } = useAppSession();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete = useCallback(async () => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const saved = await updateAccountOnboarding({ expectedRevision: account.revision, introduced: true });
      queryClient.setQueriesData({ queryKey: ['account-onboarding'] }, saved);
      await queryClient.invalidateQueries({ queryKey: ['account-onboarding'] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save your progress.');
      // A revision conflict means another session saved first; Retry needs its revision.
      await queryClient.invalidateQueries({ queryKey: ['account-onboarding'] });
    } finally { setBusy(false); }
  }, [account.revision, busy, queryClient, updateAccountOnboarding]);
  useEffect(() => { if (error) onRecoveryReady?.(); }, [error, onRecoveryReady]);
  const recorded = useRef(false);
  useEffect(() => {
    if (!recorded.current) { recorded.current = true; void complete(); }
  }, [complete]);
  return <OnboardingPage title="Opening Rally" footer={error ? <Button onClick={() => void complete()}>Retry</Button> : undefined}>{error ? <ErrorNotice>{error}</ErrorNotice> : <RallyMark />}</OnboardingPage>;
}

export function PersonalSetup({ onSaved, variant = 'onboarding', profileDetails }: { onSaved?: () => Promise<void>; variant?: 'onboarding' | 'settings'; profileDetails?: (name: string) => ReactNode }): React.JSX.Element {
  return variant === 'settings' ? <AccountProfileSettings profileDetails={profileDetails} /> : <OnboardingPersonalSetup onSaved={onSaved} />;
}

function OnboardingPersonalSetup({ onSaved }: { onSaved?: () => Promise<void> }): React.JSX.Element {
  const account = useOnboardingAccount();
  const { session, updateAccountOnboarding } = useAppSession();
  const queryClient = useQueryClient();
  // An account with no saved look starts on a random color.
  const [color, setColor] = useState<PersonalPresentation['color']>(() => account?.presentation?.color ?? PERSONAL_COLOR_KEYS[Math.floor(Math.random() * PERSONAL_COLOR_KEYS.length)]!);
  const [name, setName] = useState(account?.presentation?.displayName ?? session?.user.name ?? '');
  const [initials, setInitials] = useState(account?.presentation?.initials ?? nameInitials(session?.user.name ?? ''));
  const [draftRevision, setDraftRevision] = useState(account?.revision);
  useEffect(() => {
    if (!account || account.revision === draftRevision) return;
    setColor((current) => account.presentation?.color ?? current);
    setName(account.presentation?.displayName ?? session?.user.name ?? '');
    setInitials(account.presentation?.initials ?? nameInitials(session?.user.name ?? ''));
    setDraftRevision(account.revision);
  }, [account, draftRevision, session?.user.name]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (busy || !account || draftRevision !== account.revision) return;
    setBusy(true); setError(null);
    try {
      const updated = await updateAccountOnboarding({ expectedRevision: draftRevision, presentation: { color, avatar: 'circle', displayName: name.trim(), initials: initials.trim() } });
      queryClient.setQueryData(accountOnboardingQueryKey(session?.user.email), updated);
      await queryClient.invalidateQueries({ queryKey: ['workspace-members'] });
      await onSaved?.();
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save your profile.'); await queryClient.invalidateQueries({ queryKey: ['account-onboarding'] }); }
    finally { setBusy(false); }
  };
  const colorPicker = <div className="personal-colors" role="group" aria-label="Your color">{PERSONAL_COLOR_KEYS.map((value) => <button type="button" key={value} aria-label={value} aria-pressed={personalColorKey(color) === value} style={{ background: personalColor(value), color: personalColorInk(value) }} onClick={() => setColor(value)}>{personalColorKey(color) === value && <Check size={18} />}</button>)}</div>;
  return <div className="personal-setup">
    <PersonalAvatar color={color} initials={initials} className="personal-setup-preview" />
    {colorPicker}
    <label className="guided-email-field">Name<input data-saved-value={account?.presentation?.displayName ?? session?.user.name ?? ''} value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" /></label>
    <label className="guided-email-field">Avatar initials<input data-saved-value={account?.presentation?.initials ?? nameInitials(session?.user.name ?? '')} value={initials} onChange={(event) => setInitials(event.target.value)} /></label>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    <Button className="button-primary" disabled={busy || !name.trim() || !initials.trim()} onClick={() => void save()}>{busy ? 'Saving…' : onSaved ? 'Continue with this look' : 'Save appearance'}</Button>
  </div>;
}

function AccountProfileSettings({ profileDetails }: { profileDetails?: (name: string) => ReactNode }): React.JSX.Element {
  const editor = useContext(ProfileEditorContext);
  const loading = useContext(AccountLoadingContext);
  const { session } = useAppSession();
  // The account profile is the signed-in account's: on a support session, the
  // Rally staff member's, which is not the person shown here.
  if (session?.impersonator) return <p className="settings-support-note">{session.impersonator.name} is signed in as {session.user.name}. Their profile is theirs to change.</p>;
  if (!editor && loading) return <p role="status">Loading account profile…</p>;
  if (!editor) return <ErrorNotice>Account profile is unavailable.</ErrorNotice>;
  return <AccountProfileFields editor={editor} profileDetails={profileDetails} />;
}

function AccountProfileFields({ editor, profileDetails }: { editor: AccountProfileEditor; profileDetails?: (name: string) => ReactNode }): React.JSX.Element {
  const { profile, error } = useSyncExternalStore(editor.subscribe, editor.getSnapshot);
  const account = useOnboardingAccount();
  const { session } = useAppSession();
  return <div className="settings-account-profile">
    <div className="settings-list-card">
      <div className="settings-profile-card">
        <PersonalAvatar color={profile.color} initials={profile.initials} className="settings-account-avatar" />
        {profileDetails?.(profile.displayName ?? '')}
      </div>
      <label className="settings-preference-row"><SettingLabel setting={settings.profileName} /><input autoComplete="name" value={profile.displayName ?? ''} data-saved-value={account?.presentation?.displayName ?? session?.user.name ?? ''} onChange={(event) => editor.update({ displayName: event.target.value })} /></label>
      <label className="settings-preference-row"><SettingLabel setting={settings.profileInitials} /><input value={profile.initials ?? ''} data-saved-value={account?.presentation?.initials ?? nameInitials(session?.user.name ?? '')} onChange={(event) => editor.update({ initials: event.target.value })} /></label>
      <div className="settings-preference-row"><SettingLabel setting={settings.profileColor} />
        <div className="personal-colors" role="group" aria-label={settings.profileColor.label}>{PERSONAL_COLOR_KEYS.map((value) => <button type="button" key={value} aria-label={value} aria-pressed={personalColorKey(profile.color) === value} style={{ background: personalColor(value), color: personalColorInk(value) }} onClick={() => editor.update({ color: value })}>{personalColorKey(profile.color) === value && <Check size={14} />}</button>)}</div>
      </div>
    </div>
    {error && <div className="settings-account-actions" role="status"><ErrorNotice>{error}</ErrorNotice><Button onClick={editor.retry}>Retry</Button></div>}
  </div>;
}

/**
 * Routes finishing the journey keeps: one Canvas or Sidekick by its id, or a
 * template link's route, which starts its Canvas once it mounts, so a journey
 * that covered it before it could run still leads there. Not `/sidekicks/new`,
 * which creates a Sidekick as it mounts (`restorableRoute` makes the same cut).
 */
const KEPT_ROUTE = /^\/(?:(?:canvases|sidekicks)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|marketplace\/[a-z0-9-]+)$/iu;

export function WorkspaceOnboardingJourney({ workspace, children }: { workspace: Workspace | null; children: ReactNode }): React.JSX.Element {
  const account = useOnboardingAccount();
  const { api } = useAppSession();
  const { guest } = useShellCapabilities();
  // The journey sets up an Organization; a guest has none of theirs to set up.
  const eligible = Boolean(account?.eligible) && !guest;
  const queryClient = useQueryClient();
  const openLanding = useOpenLanding();
  const location = useLocation();
  const key = ['onboarding-journey', workspace?.region, workspace?.id, workspace?.currentUser.id];
  const journey = useQuery({ queryKey: key, queryFn: () => api!.getOnboardingJourney(), enabled: Boolean(api && workspace && eligible) });
  // Read while personal setup is open, so the Google step opens on known
  // connection state rather than drawing its cards as Unavailable first. These
  // are the keys the cards and Settings read, so the entries are shared.
  const nearGoogleStep = Boolean(api && workspace && eligible) && (journey.data?.stage === 'profile' || journey.data?.stage === 'connectors');
  // Read through the last step too: whether Gmail is connected decides if the
  // first-page step follows it.
  const connections = useQuery({ queryKey: ['connections'], queryFn: ({ signal }) => api!.getConnections(signal),
    enabled: Boolean(api && workspace && eligible) && journey.data !== undefined && journey.data.stage !== 'complete' });
  const catalog = useQuery({ queryKey: ['connector-catalog'], queryFn: ({ signal }) => api!.getAvailableConnectorTypes(signal), enabled: nearGoogleStep, staleTime: 30_000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const invite = useInviteEmails();
  const [sent, setSent] = useState<string[]>([]);
  const [unemailed, setUnemailed] = useState<string | null>(null);
  const [choosingFirstPage, setChoosingFirstPage] = useState(false);
  const createCanvas = useCreateCanvas();
  const advance = async (stage: OnboardingJourney['stage']) => {
    if (!journey.data) return;
    const updated = await api!.updateOnboardingJourney({ expectedRevision: journey.data.revision, stage });
    queryClient.setQueryData(key, updated);
  };
  const perform = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { await action(); }
    catch (caught) { setError(caught instanceof Error ? caught : new Error('Something went wrong. Try again.')); await journey.refetch(); }
    finally { setBusy(false); }
  };
  const content = (allowed: boolean): React.JSX.Element => <ConversationAdmissionProvider allowed={allowed}>{children}</ConversationAdmissionProvider>;
  if (!workspace) return content(false);
  if (!eligible) return content(true);
  if (journey.error && !journey.data) return <OnboardingPage title="Resume your setup" footer={<Button onClick={() => void journey.refetch()}>Retry</Button>}><ErrorNotice occurrence={journey.error}>{journey.error.message}</ErrorNotice></OnboardingPage>;
  const state = journey.data;
  // A workspace session can render while setup progress loads; only a known
  // unfinished journey interrupts it. Completed users never flash a second gate.
  if (!state) return content(false);
  if (state.stage === 'complete') return content(true);
  const finishOnboarding = async (): Promise<void> => {
    await advance('complete');
    // A Canvas or Sidekick the person was already opening when the journey
    // covered it (a shared link, or a template that started or will start a
    // Canvas) is where they were going, so they stay there. Anyone else lands
    // on the Canvases home, whose empty state offers "Start from a prompt".
    // Through the hook, so the finished journey is replaced rather than left
    // behind for Back.
    if (!KEPT_ROUTE.test(location.pathname)) openLanding();
  };
  // The last step leads to the first-page step when Gmail is connected, which
  // is the start the public site promises. Someone already opening a Canvas,
  // Sidekick or template is going somewhere, and someone who skipped Gmail has
  // no mail for the page, so both finish as before. The step is held here, not
  // stored: reopening the app returns to the step before it, which is cheap to
  // pass again, and keeps the journey's stored stages as they are.
  const afterLastStep = async (): Promise<void> => {
    if (KEPT_ROUTE.test(location.pathname)) return finishOnboarding();
    // Awaited, so a click that lands before the read does not skip the step.
    // A failed read finishes as a person without Gmail would.
    const list = connections.data ?? await queryClient.fetchQuery({ queryKey: ['connections'], queryFn: ({ signal }) => api!.getConnections(signal) }).catch(() => []);
    if (connectorScopeStates('google', list, 'google-mail-calendar')[0].status === 'healthy') setChoosingFirstPage(true);
    else await finishOnboarding();
  };
  const startFirstPage = async (prompt: string): Promise<void> => {
    await advance('complete');
    // `replace`, so Back does not return to a finished journey.
    createCanvas(prompt, { replace: true });
  };
  const afterConnectors = (): Promise<void> => state.path === 'creator' ? advance('people') : afterLastStep();
  const toGoogleStep = async (): Promise<void> => {
    // A deployment with no Google client has nothing for the step to connect.
    if (catalog.data && !catalog.data.includes('google')) return afterConnectors();
    try { await advance('connectors'); } catch (caught) {
      // An API from before the Google step refuses it with this code, and the
      // browser can deploy ahead of the API; the stage after it still works.
      if (!(caught instanceof ApiError && caught.code === 'onboarding_revision_conflict')) throw caught;
      await afterConnectors();
    }
  };
  if (choosingFirstPage) return <FirstPageStep busy={busy} error={error} onStart={(prompt) => void perform(() => startFirstPage(prompt))} onSkip={() => void perform(finishOnboarding)} />;
  if (state.stage === 'profile') return <OnboardingPage title="This is you in Rally"><PersonalSetup onSaved={toGoogleStep} /></OnboardingPage>;
  if (state.stage === 'connectors') return <ConnectGoogleStep busy={busy} error={error} onContinue={() => void perform(afterConnectors)} />;
  const inviteAddresses = invite.addresses;
  if (state.stage === 'people') return <OnboardingPage title="Add your teammates" subtitle={["Rally is designed to be multi-human. Rally lets teammates work with AI in shared (cooperative) chat, so without your teammates it won't be as fun.", "They're members right away, so you can start working with them before they first sign in."]} footer={<>
    <Button className="button-primary" disabled={busy} onClick={() => {
      const problem = inviteEmailsProblem(invite);
      if (problem) {
        setError(new Error(problem));
        return;
      }
      void perform(async () => {
        const addresses = inviteAddresses.filter((email) => !sent.includes(email));
        invite.replace(addresses);
        const { failures, unemailed } = await inviteMembers(api!, addresses, (email) => setSent((values) => [...values, email]));
        invite.replace(failures.map((failure) => failure.email));
        // Continue moves on once they have read it: they are members, only untold.
        setUnemailed(unemailed.length ? unemailedNotice(unemailed) : null);
        if (failures.length) throw new Error(failuresNotice(failures));
        if (!unemailed.length) await afterLastStep();
      });
    }}>{busy ? 'Adding…' : inviteAddresses.length ? `Add ${inviteAddresses.length} ${inviteAddresses.length === 1 ? 'teammate' : 'teammates'}` : 'Add teammates'}</Button>
    <Button disabled={busy} onClick={() => void perform(afterLastStep)}>{sent.length ? 'Continue' : 'Add later'}</Button>
  </>}>
    <InviteEmailField invite={invite} disabled={busy} />
    {sent.length > 0 && <p role="status">Added: {sent.join(', ')}</p>}
    {unemailed && <p className="invite-unemailed-notice" role="status">{unemailed}</p>}{error && <ErrorNotice occurrence={error}>{error.message}</ErrorNotice>}
  </OnboardingPage>;
  return <>{children}</>;
}

/** The personal Google connections the connectors step offers, in the order shown. */
const GOOGLE_CONNECTIONS: readonly ConnectorConnectionCardInput[] = [
  { connectorId: 'google-mail-calendar', scope: 'personal' },
  { connectorId: 'google-drive', scope: 'personal' },
];

/**
 * Connecting Gmail and Google Drive, after personal setup. The cards are the
 * ones a conversation shows, so connecting, reconnecting and the OAuth return
 * behave the same here; the workspace socket refreshes `['connections']` when
 * an authorization lands. The step can always be skipped.
 */
function ConnectGoogleStep({ busy, error, onContinue }: { busy: boolean; error: Error | null; onContinue: () => void }): React.JSX.Element {
  const { api } = useAppSession();
  const connections = useQuery({ queryKey: ['connections'], queryFn: ({ signal }) => api!.getConnections(signal), enabled: Boolean(api) });
  // One sign-in is tracked at a time, so the other card waits, as in Settings.
  const pending = useOptionalCollaborationSession()?.connectorSetup?.pendingConnectorOAuth ?? null;
  const connected = GOOGLE_CONNECTIONS.some((request) =>
    connectorScopeStates('google', connections.data ?? [], request.connectorId)[0].status === 'healthy');
  return <OnboardingPage title="Connect Gmail and Google Drive" subtitle="Let Rally work with your mail, calendar and files. You can change this later in Settings → Connections." footer={
    <Button className={connected ? 'button-primary' : undefined} disabled={busy} onClick={onContinue}>{busy ? 'Continuing…' : connected ? 'Continue' : 'Skip for now'}</Button>
  }>
    {connections.data
      ? <ConnectorConnectionsProvider connections={connections.data}>
        <div className="guided-connections">{GOOGLE_CONNECTIONS.map((request) => <ConnectorConnectionCard key={request.connectorId} request={request}
          disabled={Boolean(pending) && pending?.connectorId !== request.connectorId} />)}</div>
      </ConnectorConnectionsProvider>
      : connections.isError
        ? <><ErrorNotice occurrence={connections.error}>Rally couldn't load your connections.</ErrorNotice><Button onClick={() => void connections.refetch()}>Retry</Button></>
        : <p role="status">Checking your connections…</p>}
    {error && <ErrorNotice occurrence={error}>{error.message}</ErrorNotice>}
  </OnboardingPage>;
}

/** The Marketplace templates that read Gmail, in catalog order: what the first-page step offers. */
const MAIL_TEMPLATES = CANVAS_TEMPLATES.filter((template) => template.connectors.includes('google-mail-and-calendar'));

/**
 * The last step, once Gmail is connected: pick a page Rally builds from the
 * mail, or say it in a sentence. Either one starts a Canvas with that as its
 * first message, the same start a template link from the public site gives,
 * so the person's first Canvas is the page the site promised. It can be
 * skipped, to the Canvases home.
 */
function FirstPageStep({ busy, error, onStart, onSkip }: { busy: boolean; error: Error | null; onStart: (prompt: string) => void; onSkip: () => void }): React.JSX.Element {
  const [sentence, setSentence] = useState('');
  return <OnboardingPage title="What should Rally show you from your mail?" subtitle="Pick a page, or say what you want in one sentence. Rally reads your mail, builds the page, and keeps it up to date as new mail arrives." footer={<>
    <Button className="button-primary" disabled={busy || !sentence.trim()} onClick={() => onStart(sentence)}>{busy ? 'Starting…' : 'Build my page'}</Button>
    <Button disabled={busy} onClick={onSkip}>Skip for now</Button>
  </>}>
    <label className="guided-email-field">In your own words<input value={sentence} disabled={busy} placeholder="Show me every order in my inbox on a board." onChange={(event) => setSentence(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Enter' && sentence.trim() && !busy) onStart(sentence); }} /></label>
    <ul className="guided-first-pages" aria-label="Pages Rally can build from your mail">
      {MAIL_TEMPLATES.map((template) => <li key={template.slug}><CanvasTemplateCard compact disabled={busy} onStart={onStart} template={template} /></li>)}
    </ul>
    {error && <ErrorNotice occurrence={error}>{error.message}</ErrorNotice>}
  </OnboardingPage>;
}
