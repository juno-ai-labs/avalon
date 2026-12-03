import { RegisterPushDeviceRequestSchema } from '@rally/contracts/push-notifications';
import { MobileAuthExchangeSchema } from '@rally/contracts';
import { MobileDeviceSignInSchema } from '@rally/contracts/mobile-device';
import { MobileCrashReportSchema, MobileCrashScopeSchema } from '@rally/contracts/crash-reports';
import { z } from 'zod';
import { parseArtifactHost, parseArtifactSiteOpenPath } from '@rally/contracts';
import { HttpUrlSchema } from '@rally/contracts/url-schemas';
import { MOBILE_CONNECTOR_CALLBACK } from '@rally/contracts/connector-oauth-claim';
import { CanvasFilterFactsSchema } from '@rally/contracts/canvas-filters';

// Presentation capacity, from the approved Home + four tabs design. This is not
// a server pin limit: pins made on desktop remain in the sidebar in full.
export const VISIBLE_PIN_COUNT = 4;
export const MOBILE_CHANNEL = 'rally.mobile.v1';
export const MOBILE_COMMAND_EVENT = 'rally:mobile-command';

/** The bootstrap may redeem, but must stop before generated code loads. */
export function artifactPreparationNavigation(canonicalUrl: string, target: string): 'allow' | 'ready' | 'block' {
  try {
    const canonical = new URL(canonicalUrl);
    const url = new URL(target);
    if (url.href === canonical.href) return 'ready';
    return url.origin === canonical.origin && ['/__rally/open', '/__rally/redeem'].includes(url.pathname) ? 'allow' : 'block';
  } catch { return 'block'; }
}

export function artifactLoadFailure(access: { openUrl: string; canonicalUrl: string }, target: string, status: number): 'ignore' | 'renew' | 'fail' {
  const mainDocument = [new URL(access.openUrl).href, new URL(access.canonicalUrl).href, new URL('/__rally/redeem', access.canonicalUrl).href].includes(target);
  if (!mainDocument || status < 400) return 'ignore';
  return access.openUrl === access.canonicalUrl && [401, 403].includes(status) ? 'renew' : 'fail';
}

/** Only the serving Worker's handoff for this site can renew a lost cookie. */
export function artifactAuthHandoff(canonicalUrl: string, target: string, appUrl: string): boolean {
  try {
    const url = new URL(target);
    const host = parseArtifactHost(new URL(canonicalUrl).host);
    const handoff = parseArtifactSiteOpenPath(url.pathname);
    return url.origin === new URL(appUrl).origin && !url.username && !url.password
      && Boolean(host?.hostnameStub && handoff && host.hostnameStub === handoff.hostnameStub && host.region === handoff.region);
  } catch { return false; }
}

export const CanvasSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  icon: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  updatedAt: z.string(),
  /** What the dashboard's filters read (`@rally/contracts/canvas-filters`).
   * An older host sends none, and the dashboard then offers no filters. */
  facts: CanvasFilterFactsSchema.optional(),
});
export type CanvasSummary = z.infer<typeof CanvasSummarySchema>;
/**
 * A Canvas shared with this person in another of their Organizations, which
 * Home's dashboard lists beside this Organization's own. It is kept out of
 * `canvases` so it is never offered as a tab or a pin, which are this
 * Organization's; an older shell drops the field and shows only its own.
 */
export const SharedElsewhereSummarySchema = CanvasSummarySchema.extend({
  organization: z.object({ id: z.string().min(1), name: z.string(), region: z.string().min(1) }),
});
export type SharedElsewhereSummary = z.infer<typeof SharedElsewhereSummarySchema>;

/**
 * The account and Organization settings pages Home can show in its mobile
 * presentation: the shared Settings screen's sections, less the Mac app's own
 * (`application`) and a single connection's page, which Connections opens.
 */
export const MOBILE_SETTINGS_SECTIONS = ['account', 'preferences', 'memories', 'notifications', 'workspace', 'members', 'billing', 'internet-access', 'connections'] as const;
export const MobileSettingsSectionSchema = z.enum(MOBILE_SETTINGS_SECTIONS);
export type MobileSettingsSection = z.infer<typeof MobileSettingsSectionSchema>;
/** Each page's name, for the shell's row and Home's title alike. */
export const MOBILE_SETTINGS_TITLES: Record<MobileSettingsSection, string> = {
  account: 'Profile', preferences: 'Preferences', memories: 'Memories', notifications: 'Notifications',
  workspace: 'Organization', members: 'Members', billing: 'Billing', 'internet-access': 'Security', connections: 'Connections',
};

/** The Google products the sidebar can offer. */
export const GOOGLE_CONNECT_PRODUCTS = ['google-mail-calendar', 'google-drive'] as const;
export type GoogleConnectProduct = (typeof GOOGLE_CONNECT_PRODUCTS)[number];

export const MobileSnapshotSchema = z.object({
  userId: z.string(),
  userName: z.string(),
  workspaceId: z.string(),
  workspaceName: z.string(),
  workspacePath: z.string().regex(/^\/app\/workspaces\/[^/?#]+\/[^/?#]+$/u),
  canvases: z.array(CanvasSummarySchema),
  sharedElsewhere: z.array(SharedElsewhereSummarySchema).default([]),
  pins: z.array(z.string()),
  hasMore: z.boolean(),
  loading: z.boolean(),
  pinBusy: z.boolean(),
  pinError: z.string().nullable(),
  directoryError: z.boolean().default(false),
  canvasId: z.string().nullable(),
  tabId: z.string().nullable(),
  view: z.enum(['home', 'artifact', 'conversation', 'create', 'settings']),
  title: z.string(),
  artifactId: z.string().nullable(),
  artifactPicker: z.boolean(),
  /** The canvas's artifacts, when it has more than one and the shell declares
   * {@link CANVAS_ARTIFACT_PICKER_CAPABILITY}: the shell draws the picker. */
  artifacts: z.array(z.lazy(() => PreparedArtifactSchema)).optional(),
  inlineChat: z.boolean().optional(),
  /** The Google product the sidebar offers to connect (`connect-google`), and
   * whether a sign-in holds it. Absent from an older host, and null when there
   * is nothing to offer; the shell then draws no row. A product this shell
   * does not know reads as nothing to offer rather than failing the snapshot. */
  googleConnect: z.object({ product: z.string(), busy: z.boolean(), pending: z.boolean().optional() }).nullable()
    .transform((offer) => offer && (GOOGLE_CONNECT_PRODUCTS as readonly string[]).includes(offer.product)
      ? { product: offer.product as GoogleConnectProduct, busy: offer.busy, pending: offer.pending ?? false } : null)
    .optional(),
  /** The settings pages this person may open through `settings`. An older
   * host omits it and can open none, so the shell offers none. It stays open
   * to any string: a newer host's section would otherwise fail an older
   * shell's whole snapshot. The shell keeps the sections it knows. */
  settingsSections: z.array(z.string())
    .transform((sections) => sections.filter((section): section is MobileSettingsSection => MobileSettingsSectionSchema.safeParse(section).success))
    .optional(),
  /** The account has not signed in yet (`docs/unclaimed-accounts.md`): Settings offers sign-in, not sign-out. */
  unclaimed: z.boolean().optional(),
});
export type MobileSnapshot = z.infer<typeof MobileSnapshotSchema>;

export const NativeArtifactSchema = z.object({
  canvasId: z.string(), resourceId: z.string(), version: z.number().int().positive(),
  openUrl: z.string(), canonicalUrl: z.string(),
});
export type NativeArtifact = z.infer<typeof NativeArtifactSchema>;

/** Artifact code gets its own origin and no application bridge. */
export function trustedArtifact(access: NativeArtifact, domain: string): boolean {
  try {
    const opened = new URL(access.openUrl), canonical = new URL(access.canonicalUrl);
    const suffix = `.${domain}`;
    return opened.origin === canonical.origin && opened.hostname.endsWith(suffix)
      && !opened.hostname.slice(0, -suffix.length).includes('.')
      && opened.hostname.length > suffix.length && !opened.username && !opened.password
      && !canonical.username && !canonical.password
      && (opened.protocol === 'https:' || (opened.protocol === 'http:' && domain.endsWith('.localhost')));
  } catch { return false; }
}

export const PreparedArtifactSchema = z.object({ resourceId: z.string(), title: z.string(), version: z.number().int().positive(), kind: z.enum(['file', 'site', 'archive']) });
export type PreparedArtifact = z.infer<typeof PreparedArtifactSchema>;
/** A pin's preferred site. `artifacts`, every artifact of a canvas with more than
 * one, is sent only to a shell that declares {@link ARTIFACT_PICKER_CAPABILITY}. */
export const PreparedCanvasSchema = z.object({ canvasId: z.string(), resourceId: z.string(), version: z.number().int().positive(), title: z.string(), artifacts: z.array(PreparedArtifactSchema).optional() });
/** The native shell draws a pin's artifact picker. An older shell, which would
 * show only the preferred site, never declares it, so it is never sent the list. */
export const ARTIFACT_PICKER_CAPABILITY = 'artifact-picker';
/** The shell draws a Settings page's header, so Home may report `view: 'settings'`,
 * which an older shell's snapshot schema would reject. */
export const SETTINGS_CAPABILITY = 'settings';
/** The shell opens `open-external` links itself. Its WebView creates no child
 * window, so the browser's reserve-a-blank-tab pattern opens nothing there. */
export const OPEN_EXTERNAL_CAPABILITY = 'open-external';
/** The shell runs connector sign-in in an auth session and hands its callback back as `connector-complete`. */
export const CONNECTOR_AUTH_SESSION_CAPABILITY = 'connector-auth-session';
/** The shell draws the artifact picker over every canvas, not only a pin, and
 * presents a canvas's own artifact tapped in chat. An older shell gets the page's
 * own picker and the chat's side panel. */
export const CANVAS_ARTIFACT_PICKER_CAPABILITY = 'canvas-artifact-picker';
/** The shell answers `signed-out` with `device-sign-in` or `device-sign-in-unavailable`,
 * so the page waits on its boot screen rather than offering sign-in first
 * (`docs/unclaimed-accounts.md`). An older shell never answers, so the page offers sign-in. */
export const DEVICE_SIGN_IN_CAPABILITY = 'device-sign-in';
/** What this shell declares to the browser host. */
export const MOBILE_CAPABILITIES = [ARTIFACT_PICKER_CAPABILITY, CANVAS_ARTIFACT_PICKER_CAPABILITY, SETTINGS_CAPABILITY, OPEN_EXTERNAL_CAPABILITY, CONNECTOR_AUTH_SESSION_CAPABILITY, DEVICE_SIGN_IN_CAPABILITY];
export const MOBILE_CAPABILITIES_GLOBAL = '__RALLY_MOBILE_CAPABILITIES__';
export type PreparedCanvas = z.infer<typeof PreparedCanvasSchema>;

/** A web build is named by its entry script, whose hash changes with any chunk it loads. */
export function webBuildFromHtml(html: string): string | null {
  return /<script\b[^>]*\btype="module"[^>]*\bsrc="(\/assets\/[^"]+\.js)"/u.exec(html)?.[1] ?? null;
}

export const MobileEventSchema = z.discriminatedUnion('type', [
  // `build` is the page's entry script path. Older hosts omit it.
  z.object({ type: z.literal('ready'), waitForContent: z.boolean().optional(), build: z.string().optional() }),
  z.object({ type: z.literal('screen-ready') }),
  z.object({ type: z.literal('crash-permission'), requestId: z.string().uuid(), scope: MobileCrashScopeSchema, enabled: z.boolean() }),
  z.object({ type: z.literal('crash-uploaded'), scope: MobileCrashScopeSchema, uploadId: z.string().uuid(), ok: z.boolean() }),
  z.object({ type: z.literal('notification-opened'), url: HttpUrlSchema }),
  z.object({ type: z.literal('push-device-result'), requestId: z.string().uuid(), userId: z.string(), workspaceId: z.string(), ok: z.boolean(), enabled: z.boolean() }),
  /** Open sign-in. `claimToken`, from an unclaimed account, makes a first-time identity that account. */
  z.object({ type: z.literal('sign-in'), claimToken: z.string().min(1).optional() }),
  z.object({ type: z.literal('prepared-canvas'), userId: z.string(), workspaceId: z.string(), canvasId: z.string(), canvas: PreparedCanvasSchema.nullable() }),
  z.object({ type: z.literal('prepared-artifact'), requestId: z.string(), artifact: NativeArtifactSchema.nullable() }),
  z.object({ type: z.literal('artifact'), artifact: NativeArtifactSchema }),
  z.object({ type: z.literal('artifact-unavailable'), canvasId: z.string(), resourceId: z.string() }),
  /** Present a canvas, at one of its artifacts when `artifactId` names one. Every
   * place the page opens a canvas sends this, so the shell routes them alike. */
  z.object({ type: z.literal('open-canvas'), id: z.string().min(1), artifactId: z.string().min(1).optional() }),
  /** A link the page would open in a new tab (checkout, a connector's sign-in). */
  z.object({ type: z.literal('open-external'), url: HttpUrlSchema }),
  /** A connector's sign-in page, which returns to the app's connector callback. */
  z.object({ type: z.literal('connector-authorize'), url: HttpUrlSchema }),
  z.object({ type: z.literal('signed-out') }),
  /** How a `device-sign-in` ended; `code` names the failure, such as `DEVICE_ALREADY_USED`. */
  z.object({ type: z.literal('device-sign-in-result'), ok: z.boolean(), code: z.string().max(80).optional() }),
  /** How claiming the unclaimed account with a finished sign-in ended, and what to tell the person when it did not. */
  z.object({ type: z.literal('claim-result'), ok: z.boolean(), message: z.string().max(500).optional() }),
  /** Something the person asked for needs a real identity; the shell offers sign-in. */
  z.object({ type: z.literal('sign-in-required'), message: z.string().max(500) }),
  z.object({ type: z.literal('snapshot'), snapshot: MobileSnapshotSchema }),
  /** A tap felt in the hand (`haptics.ts` in the shared renderer). An older shell drops it. */
  z.object({ type: z.literal('haptic'), kind: z.enum(['light', 'medium', 'success', 'error']) }),
]);
export type MobileEvent = z.infer<typeof MobileEventSchema>;

export const MobileCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('home') }),
  z.object({ type: z.literal('crash-status'), requestId: z.string().uuid() }),
  z.object({ type: z.literal('crash-upload'), report: MobileCrashReportSchema }),
  z.object({ type: z.literal('push-device'), requestId: z.string().uuid(), userId: z.string(), workspaceId: z.string(), installationId: z.string().uuid(), registration: RegisterPushDeviceRequestSchema.nullable() }),
  z.object({ type: z.literal('open-notification'), url: HttpUrlSchema }),
  z.object({ type: z.literal('sign-in-complete'), proof: MobileAuthExchangeSchema }),
  /** The Keychain secret and Apple's proofs, for `POST /browser/mobile/device`. Sent only to the first-party page, like `sign-in-complete`. */
  z.object({ type: z.literal('device-sign-in'), request: MobileDeviceSignInSchema }),
  /** The shell is about to open sign-in; the page answers `sign-in`, with a claim token when unclaimed. */
  z.object({ type: z.literal('claim-sign-in') }),
  /** This device makes no unclaimed account; the page offers sign-in. */
  z.object({ type: z.literal('device-sign-in-unavailable') }),
  // Marketplace opens the create flow on its templates; an older host drops
  // the field and opens the prompt form instead.
  z.object({ type: z.literal('create'), marketplace: z.boolean().optional() }),
  z.object({ type: z.literal('open-chat'), id: z.string().min(1) }),
  z.object({ type: z.literal('close-chat') }),
  /** Show a shared Settings page in Home; `home` leaves it. */
  z.object({ type: z.literal('settings'), section: MobileSettingsSectionSchema }),
  z.object({ type: z.literal('open'), id: z.string().min(1), pinned: z.boolean(), artifactId: z.string().min(1).optional() }),
  /** Open a Canvas in another of this person's Organizations, switching to it. */
  z.object({ type: z.literal('open-elsewhere'), region: z.string().min(1), workspaceId: z.string().min(1), canvasId: z.string().min(1) }),
  z.object({ type: z.literal('pin'), id: z.string().min(1), pinned: z.boolean(), beforeId: z.string().min(1).optional() }),
  z.object({ type: z.literal('reorder'), ids: z.array(z.string().min(1)) }),
  z.object({ type: z.literal('load-more') }),
  z.object({ type: z.literal('refresh') }),
  /** Starts the Google sign-in the snapshot's `googleConnect` offers. */
  z.object({ type: z.literal('connect-google') }),
  z.object({ type: z.literal('sign-out') }),
  z.object({ type: z.literal('switch-workspace') }),
  z.object({ type: z.literal('open-prepared-artifact'), requestId: z.string(), userId: z.string(), workspaceId: z.string(), canvas: PreparedCanvasSchema }),
  z.object({ type: z.literal('reopen-artifact'), canvasId: z.string(), resourceId: z.string() }),
  /** The connector callback a `connector-authorize` auth session returned to. */
  z.object({ type: z.literal('connector-complete'), url: z.string().startsWith(MOBILE_CONNECTOR_CALLBACK) }),
]);
export type MobileCommand = z.infer<typeof MobileCommandSchema>;

export const MobileEnvelopeSchema = z.object({
  channel: z.literal(MOBILE_CHANNEL),
  token: z.string().min(1),
  event: MobileEventSchema,
});

/** Only the configured application origin can supply shell state. */
export function isAppUrl(candidate: string, appUrl: string): boolean {
  try {
    const target = new URL(candidate);
    const app = new URL(appUrl);
    return target.origin === app.origin && !target.username && !target.password
      && (target.pathname === '/' || target.pathname.startsWith('/app/'));
  } catch { return false; }
}

export function parseMobileEvent(data: string, url: string, appUrl: string, token: string): MobileEvent | null {
  if (!isAppUrl(url, appUrl)) return null;
  try {
    const parsed = MobileEnvelopeSchema.safeParse(JSON.parse(data));
    return parsed.success && parsed.data.token === token ? parsed.data.event : null;
  } catch { return null; }
}

export function mobileUrl(base: string, workspacePath?: string, conversationId?: string): string {
  const url = new URL(workspacePath ?? '/', base);
  url.searchParams.set('mobile', '1');
  url.hash = conversationId ? `/canvases/${encodeURIComponent(conversationId)}?view=chat` : '/canvases';
  return url.href;
}

/** Used by native injection and the browser preview. Payloads remain data. */
export function commandScript(command: MobileCommand, appUrl?: string): string {
  const dispatch = `window.dispatchEvent(new CustomEvent(${JSON.stringify(MOBILE_COMMAND_EVENT)}, {detail: ${JSON.stringify(command)}}));`;
  // Re-check at execution, since navigation can race an authentication sheet.
  // In particular, a same-origin resource document must never receive proof.
  return appUrl
    ? `if (location.origin === ${JSON.stringify(new URL(appUrl).origin)} && (location.pathname === "/" || location.pathname.startsWith("/app/"))) { ${dispatch} } true;`
    : `${dispatch} true;`;
}

export function movePin(ids: readonly string[], from: number, to: number): string[] {
  const result = [...ids];
  if (from < 0 || to < 0 || from >= ids.length || to >= ids.length) return result;
  const [id] = result.splice(from, 1);
  if (id !== undefined) result.splice(to, 0, id);
  return result;
}

/** New hosts wait for usable content; older deployed hosts keep their handshake. */
export function mobileContentReady(event: MobileEvent): boolean {
  return (event.type === 'ready' && !event.waitForContent)
    || event.type === 'screen-ready' || event.type === 'signed-out'
    || (event.type === 'snapshot' && (!event.snapshot.loading || event.snapshot.directoryError));
}
