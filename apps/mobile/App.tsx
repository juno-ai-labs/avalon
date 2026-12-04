import { usePreparedSiteAccess } from './src/prepared-site-access';
import { useAppResume } from './src/use-app-resume';
import { usePreparedCanvases } from './src/prepared-canvases';
import { directoryKey } from './src/directory';
import { loadSavedDirectory, saveDirectory } from './src/saved-directory';
import { loadSavedPins, savePins } from './src/saved-pins';
import { requestArtifactAccess } from './src/artifact-access';
import { loadRememberedSites, saveRememberedSites } from './src/remembered-sites';
import { acceptFreshAccess } from './src/canonical-first';
import { deployedWebBuild } from './src/web-build';
import { Dashboard } from './src/Dashboard';
import { ArtifactPicker, ARTIFACT_PICKER_HEIGHT } from './src/ArtifactPicker';
import { FloatingHeader, type FloatingHeaderActions } from './src/FloatingHeader';
import { EdgePull, type EdgePullTarget } from './src/EdgePull';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { statusBarStyleFor } from './src/artifact-presentation';
import { dashboardVisible } from './src/dashboard-visibility';
import { HOME_RENDERER, recovery } from './src/recovery-order';
import { useCrashReporting } from './src/crashes';
import { RecoveryBoundary } from './src/RecoveryBoundary';
import { SettingsScreen } from './src/SettingsScreen';
import { registerBackgroundSync } from './src/background';
import { useNotifications } from './src/notifications';
import { notificationTarget } from './src/notification-target';
import { notificationPresentation, pinSlotFor, type Presentation } from './src/present-target';
import { recordFailure, recordTiming, shareDiagnostics } from './src/diagnostics';
import * as Notifications from 'expo-notifications';
import { useNetworkState } from 'expo-network';
import { type ComponentRef, type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, BackHandler, Linking, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type KeyboardEvent, type ImageSourcePropType } from 'react-native';
// Expo Router carries its own React Navigation; hooks must read its contexts.
import { DefaultTheme, DarkTheme, ThemeProvider, useHeaderHeight, useIsFocused, useNavigation, useNavigationState, useRoute, CommonActions, type NavigationProp, type ParamListBase, type RouteProp, type TabNavigationState } from 'expo-router/react-navigation';
import { Stack, useNavigationContainerRef, usePathname } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { SafeAreaView } from 'react-native-screens/experimental';
import { Menu, MessageCircle, Plus, X } from 'lucide-react-native';
import { StatusBar, useVerticalBarEdgeIOS } from 'expo-status-bar';
import { IPAD } from './src/split-device';
import { stageBottomReach } from './src/layout';
import { systemSignIn } from './src/auth';
import { DEVICE_ALREADY_USED } from '@rally/contracts/mobile-device';
import { deviceSignInRequest, markSignedInDevice, retireDeviceAccount } from './src/device-integrity';
import { CanvasWebView, ArtifactView, ArtifactSessionPreparation, type CanvasWebViewHandle } from './src/CanvasWebView';
import { NativeTabIcon } from './src/NativeTabIcon';
import { frontTabPushed } from './src/tab-hold';
import { returnTabsToCanvas } from './src/tab-reset';
import { allocatePinSlots, pinSlotOrder } from './src/pin-routes';
import { Sidebar } from './src/Sidebar';
import { SidebarDockProvider, useDockedSidebarContent, useSidebarDock } from './src/SidebarDock';
import { mobileContentReady, mobileUrl, trustedArtifact, VISIBLE_PIN_COUNT, type CanvasSummary, type NativeArtifact, type MobileCommand, type MobileEvent, type MobileSettingsSection, type MobileSnapshot, type PreparedArtifact, type PreparedCanvas, type SharedElsewhereSummary } from './src/protocol';
import { playHaptic } from './src/haptics';
import { useTheme } from './src/theme';

const APP_URL = process.env.EXPO_PUBLIC_RALLY_APP_URL || 'https://app.rallywith.ai';
const ARTIFACT_DOMAIN = process.env.EXPO_PUBLIC_RALLY_ARTIFACT_DOMAIN || 'rallyusercontent.com';
const START_URL = mobileUrl(APP_URL);
// Opening Home at the last organization skips the session and organization-list
// reads before it can draw. `HOME_FALLBACK` recovers if that access is gone.
const SAVED_DIRECTORY = loadSavedDirectory();
const PREPARED_PINS = {
  store: { initial: loadSavedPins(), save: savePins },
  direct: (directory: MobileSnapshot, canvas: PreparedCanvas) => requestArtifactAccess(APP_URL, directory, canvas, { report: (reason) => recordFailure('artifact_access_failed', reason) }),
};
const JS_STARTED = performance.now();
const REMEMBERED_SITES = loadRememberedSites();
let dashboardTimed = false;
const HOME_URL = SAVED_DIRECTORY ? mobileUrl(APP_URL, SAVED_DIRECTORY.workspacePath) : START_URL;
/** Home's tab route: the `(home)` copy of the shared tab directory
 * (`app/(main)/(tabs)/(home,pin-1,…)/`). Its canvas id stays 'Home'. */
export const HOME_ROUTE = '(home)';
/** The four pinned-canvas tab routes. Native tabs are declared, not created, so
 * pins fill fixed slots and keep their destination while others move. */
export const PIN_ROUTES = ['(pin-1)', '(pin-2)', '(pin-3)', '(pin-4)'] as const;
/** A tab screen's tab-level navigation and route, and the navigation of the
 * tab's own stack screen, whose options are the header. */
export type TabScreenProps = {
  navigation: NavigationProp<ParamListBase, string, string | undefined, TabNavigationState<ParamListBase>, object, { tabPress: { data: undefined; canPreventDefault: true } }>;
  route: RouteProp<ParamListBase>;
  header: NavigationProp<ParamListBase>;
};
type TabRoute = Pick<TabScreenProps, 'navigation' | 'route'> & { selected: boolean };
/** What a tab's stack layout lends the screen inside it: the tab's own route and navigation. */
const TabRouteContext = createContext<TabRoute | null>(null);
/**
 * Every tab's layout (`app/(main)/(tabs)/(home,pin-1,…)/_layout.tsx`): the
 * tab's own stack, its canvas first, with Settings, Diagnostics and the
 * conversation sheet pushed over it. Why stacks sit inside the tabs, never
 * around them: rule 1 of `docs/ios-adaptive-navigation.md`.
 */
export function TabStack() {
  const navigation = useNavigation<TabScreenProps['navigation']>();
  const route = useRoute<RouteProp<ParamListBase>>();
  const selected = useNavigationState((state) => state.routes[state.index]?.key === route.key);
  const { colors } = useTheme();
  const value = useMemo(() => ({ navigation, route, selected }), [navigation, route, selected]);
  return <TabRouteContext value={value}>
    <Stack>
      <Stack.Screen name="index" options={{ headerTitle: '', headerTransparent: true, headerShadowVisible: false, headerTintColor: colors.text }} />
      <Stack.Screen name="settings" options={{ title: 'Settings', headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerShadowVisible: false, headerTintColor: colors.text }} />
      <Stack.Screen name="diagnostics" options={{ title: 'Diagnostics', headerShadowVisible: false, headerStyle: { backgroundColor: colors.background }, headerTintColor: colors.text, headerBackTitle: 'Settings' }} />
      <Stack.Screen name="conversation" options={{ presentation: Platform.OS === 'ios' ? 'formSheet' : 'card', title: 'Conversation', sheetGrabberVisible: true }} />
    </Stack>
  </TabRouteContext>;
}
/** A tab's first screen: Home's frame in Home's tab, the slot's canvas in a pin's. */
export function TabRoot() {
  const tab = useContext(TabRouteContext);
  return tab?.route.name === HOME_ROUTE ? <HomeRoute /> : <PinSlotRoute />;
}
/** Whether a tab has a screen pushed over its canvas, from the navigation container's state. */
function useFrontTabPushed(): boolean {
  const root = useNavigationContainerRef();
  const [pushed, setPushed] = useState(false);
  useEffect(() => {
    const read = () => setPushed(frontTabPushed(root.isReady() ? root.getRootState() : undefined));
    read();
    return root.addListener('state', read);
  }, [root]);
  return pushed;
}
/**
 * The pins the tabs show. A change to the pins changes which tabs show, and
 * that remounts every tab, dropping whatever each has pushed (Settings,
 * Diagnostics, the conversation sheet). A pin can change from another device
 * at any moment, so while the front tab has a screen pushed the tabs keep
 * their pins, and take the new ones once the person is back on its canvas. A
 * change of Organization is never held. The sidebar shows the live list.
 */
function useTabPins(directory: MobileSnapshot | null): readonly string[] {
  const scope = directory ? `${directory.userId}:${directory.workspaceId}` : '';
  const livePins = directory?.pins.slice(0, VISIBLE_PIN_COUNT) ?? [];
  const pushed = useFrontTabPushed();
  const [held, setHeld] = useState({ scope, pins: livePins });
  const holding = pushed && held.scope === scope;
  if (!holding && (held.scope !== scope || held.pins.join(';') !== livePins.join(';'))) setHeld({ scope, pins: livePins });
  return holding ? held.pins : livePins;
}
/** Shows Home at its canvas, with every tab back at its own. */
function showHomeTab(root: ReturnType<typeof useNavigationContainerRef>) {
  returnTabsToCanvas(root);
  root.dispatch(CommonActions.navigate(HOME_ROUTE));
}
/** The tab's navigation and route, and its stack screen's for the header, for the screen components below. */
export function useTabScreenProps(): TabScreenProps {
  const tab = useContext(TabRouteContext);
  if (!tab) throw new Error('A tab screen must sit in its TabStack');
  const header = useNavigation<NavigationProp<ParamListBase>>();
  return { navigation: tab.navigation, route: tab.route, header };
}

/** Where an inline chat returns: the canvas whose tab opened it ('Home' for Home),
 * found in its slot on close. `auto` marks a chat Home arrived at by itself (the
 * create flow, a notification, an empty canvas): it closes onto its canvas. */
type ChatReturn = { scope: string; canvas: string; auto?: boolean };
type Session = {
  chatReturn: ChatReturn | null;
  setChatReturn: (value: ChatReturn | null) => void;
  /** Set while a chat is closing, until Home's page leaves it, so its last
   * snapshot does not mark the chat open again. */
  chatClosing: React.RefObject<boolean>;
  prepared: ReturnType<typeof usePreparedCanvases>;
  directory: MobileSnapshot | null;
  updateDirectory: (snapshot: MobileSnapshot | null) => void;
  controls: React.RefObject<Map<string, CanvasWebViewHandle>>;
  /** Home's own sender, which holds a command until Home's page answers. */
  homeSender: React.RefObject<((command: MobileCommand) => void) | null>;
  directoryOwner: React.RefObject<string>;
  signIn: (web: CanvasWebViewHandle | null) => Promise<void>;
  signOut: () => void;
  deviceSignIn: (web: CanvasWebViewHandle | null, forceProofs?: boolean) => Promise<void>;
  deviceSignInEnded: (web: CanvasWebViewHandle | null, ok: boolean, code?: string) => void;
  claimEnded: (ok: boolean, message?: string) => void;
  offerSignIn: (message: string) => void;
  authEpoch: number;
  notifications: ReturnType<typeof useNotifications>;
  receiveCrashEvent: (event: MobileEvent) => void;
  notificationOpened: (url: string) => void;
  homeStale: boolean;
  reportHomeBuild: (build: string | undefined) => void;
  /** The live directory, or the saved copy until Home delivers it. For display only. */
  shownDirectory: MobileSnapshot | null;
  /** The pins the tabs show: the live ones, or those held while the front tab has a screen pushed (`useTabPins`). */
  tabPins: readonly string[];
  /** The site a canvas last showed, on its cookie, for this account. */
  rememberedSite: (canvasId: string) => NativeArtifact | null;
  rememberSite: (access: NativeArtifact) => void;
  claimStatusBar: (owner: string, background: string) => void;
  releaseStatusBar: (owner: string) => void;
  /** The status bar style an artifact in front claimed, for controls drawn over it. */
  artifactTone: 'light' | 'dark' | undefined;
  openSettingsSection: (section: MobileSettingsSection) => void;
  accountCommand: (type: 'sign-out' | 'switch-workspace') => void;
  /** The one way a canvas opens, set by `CanvasStage` (see `present` there). */
  present: React.RefObject<((target: Presentation) => void) | null>;
};
const SessionContext = createContext<Session | null>(null);
const CanvasRoutesContext = createContext<Record<string, string | null>>({});
/** The pins the tab bar shows, in order: the live ones, or those held while a screen is pushed. */
const TabPinsContext = createContext<readonly string[]>([]);
/** Each tab's rasterized icon, by canvas id ('Home' for Home). */
const TabImagesContext = createContext<Record<string, ImageSourcePropType>>({});
/** What Home's tab route lends Home's staged screen: its navigation, route and focus. */
type HomeRegistration = { navigation: TabScreenProps['navigation']; route: TabScreenProps['route']; header: TabScreenProps['header']; focused: boolean; shown: boolean; frame: object };
/**
 * Whether a tab's staged view is drawn. The stage sits above the routes, so it
 * hides while a screen is pushed over the tabs (it would cover Settings). The
 * conversation form sheet is presented by UIKit above the whole window, so
 * the selected tab stays drawn behind it, as content does behind any sheet.
 */
function useTabShown(focused: boolean): boolean {
  const selected = useContext(TabRouteContext)?.selected ?? false;
  const pathname = usePathname();
  return focused || (selected && pathname === '/conversation');
}
/** How Home's tab route and Home's staged screen find each other across remounts. */
const HomeStageContext = createContext<{
  register: (registration: HomeRegistration) => void;
  /** A frame unmounting; the navigator may hand its successor the same navigation object, so frames are told apart by `frame`. */
  blur: (frame: object) => void;
  /** Home's screen shows an artifact under the floating header, so its frame runs under the status bar. */
  headerHidden: boolean;
  setHeaderHidden: (hidden: boolean) => void;
  /** How Home's screen opens a canvas that has no tab of its own. */
  opener: React.RefObject<((target: Presentation) => void) | null>;
}>({ register: () => undefined, blur: () => undefined, headerHidden: false, setHeaderHidden: () => undefined, opener: { current: null } });
type StageFrame = { x: number; y: number; width: number; height: number };
/** Where a staged view goes, in the stage layer's coordinates, and how far it
 * reaches past its frame's bottom (`stageBottomReach`), which its page pads. */
function useStagePlacement(frame: StageFrame, origin: { x: number; y: number }) {
  const { height: windowHeight } = useWindowDimensions();
  // The app's root provider: the window's own insets, not a screen's.
  const insets = useSafeAreaInsets();
  const reach = stageBottomReach(frame, windowHeight, insets.bottom);
  return { reach, style: { position: 'absolute' as const, left: frame.x - origin.x, top: frame.y - origin.y, width: frame.width, height: frame.height + reach } };
}
/** A screen with a native artifact in front hides the native header and shows these instead. */
const FloatingHeaderContext = createContext<{ show: (owner: string, actions: FloatingHeaderActions) => void; hide: (owner: string) => void }>({ show: () => undefined, hide: () => undefined });
/** The focused screen's sidebar for the iOS edge pull; `x` is the finger's offset its drawer follows. */
const SidebarEdgeContext = createContext<{ x: Animated.Value; show: (owner: string, target: EdgePullTarget) => void; hide: (owner: string) => void }>({ x: new Animated.Value(0), show: () => undefined, hide: () => undefined });
/** Registers a screen's sidebar with the edge pull while the screen is focused. */
function useSidebarEdge(owner: string, active: boolean, open: () => void) {
  const sidebarEdge = useContext(SidebarEdgeContext);
  const target = useRef<EdgePullTarget>(null);
  useEffect(() => {
    if (!active) return;
    sidebarEdge.show(owner, { begin: () => target.current?.begin(), end: (...args) => target.current?.end(...args) });
    return () => sidebarEdge.hide(owner);
  }, [active, sidebarEdge, owner]);
  const pull = useMemo(() => ({ x: sidebarEdge.x, open }), [sidebarEdge.x, open]);
  return { ref: target, pull };
}
/**
 * Where an artifact's header buttons go, which also decides what its frame
 * clears. Staged artifacts draw above the routes, so they must never cover a
 * native bar: on iPhone the native header gives way to the floating one over
 * the artifact, which runs under the status bar; on iPhone Duo the system
 * moves the header into the side rail beside the artifact; on iPad the header
 * shares the top with the tab bar, so it stays and the artifact sits below both.
 */
function useArtifactHeader(): 'floating' | 'rail' | 'top' {
  const verticalBarEdge = useVerticalBarEdgeIOS();
  return verticalBarEdge !== null ? 'rail' : IPAD ? 'top' : 'floating';
}
let knownHeaderHeight = 0;
/** The header's last known height, for views staged outside the navigators. */
function useKnownHeaderHeight(): number {
  const insets = useSafeAreaInsets();
  return knownHeaderHeight || insets.top + 44;
}
/** The header's height, kept while the header is hidden over an artifact, so the
 * artifact's inset does not jump when the native header gives way to the floating one. */
function useArtifactHeaderHeight(): number {
  const height = useHeaderHeight();
  const insets = useSafeAreaInsets();
  if (height > 0) knownHeaderHeight = height;
  return knownHeaderHeight || insets.top + 44;
}
/** How a pinned tab tells the PinStage where its frame is and whether it is in front. */
const PinStageContext = createContext<{
  frame: (canvasId: string, frame: StageFrame) => void;
  front: (canvasId: string, focused: boolean) => void;
  /** Hand a pin to the browser renderer at an artifact the native view cannot show (a plain file). */
  browser: (canvasId: string, resourceId: string) => void;
  browserPins: Record<string, string>;
  /** The site a staged pin shows when it is not the pin's preferred one. */
  select: (canvasId: string, resourceId: string | null) => void;
  selected: Record<string, string>;
}>({ frame: () => undefined, front: () => undefined, browser: () => undefined, browserPins: {}, select: () => undefined, selected: {} });
function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('Canvas session provider is missing');
  return session;
}

/** The native app is Expo Router's root over `app/`; web keeps App.web.tsx's preview.
 * This is the component `expo-router/entry` registers. The app keeps its own
 * entry (`index.ts`) because `./src/runtime` must load before anything else,
 * and `App.web.tsx` must stay the web build's root; re-check this path on an
 * Expo Router upgrade, since it is a build file rather than a public export. */
export { App as default } from 'expo-router/build/qualified-entry';

/** Everything the routes share: the session, theme and sidebar dock. `app/_layout.tsx` renders the routes inside it. */
export function AppShell({ children }: { children: ReactNode }) { return <RecoveryBoundary><AppContent>{children}</AppContent></RecoveryBoundary>; }

function AppContent({ children }: { children: ReactNode }) {
  const rootNavigation = useNavigationContainerRef();
  const { colors, isDark } = useTheme();
  const [directory, setDirectory] = useState<MobileSnapshot | null>(null);
  const directoryKeyRef = useRef('');
  // Display only: the dashboard draws from the saved copy until Home delivers
  // the live directory. Hooks that act on the account wait for the live one.
  const [savedDirectory, setSavedDirectory] = useState(SAVED_DIRECTORY);
  const [rememberedSites, setRememberedSites] = useState(REMEMBERED_SITES);
  // An artifact in front sets the status bar text to read over its own
  // background; whoever claimed it releases it when the artifact leaves.
  const [artifactStatusBar, setArtifactStatusBar] = useState<{ owner: string; style: 'light' | 'dark' } | null>(null);
  const claimStatusBar = useCallback((owner: string, background: string) => {
    const style = statusBarStyleFor(background);
    setArtifactStatusBar((current) => current?.owner === owner && current.style === style ? current : { owner, style });
  }, []);
  const releaseStatusBar = useCallback((owner: string) => setArtifactStatusBar((current) => current?.owner === owner ? null : current), []);
  useEffect(() => { saveRememberedSites(rememberedSites); }, [rememberedSites]);
  const updateDirectory = useCallback((next: MobileSnapshot | null) => {
    // A signed-out answer can come before any live directory, when the key below
    // is already empty; the saved copy must still go, or the last account's
    // canvases reappear at the next launch.
    if (!next) { setSavedDirectory(null); setRememberedSites({}); saveDirectory(null); }
    const key = directoryKey(next);
    if (key === directoryKeyRef.current) return;
    directoryKeyRef.current = key;
    setDirectory(next);
    saveDirectory(next);
    // A device that has held a signed-in account never makes a new unclaimed
    // one. A secret it holds stays: until a claim or switch moves its work,
    // that secret is the only way back to it.
    if (next && !next.unclaimed) void markSignedInDevice().catch(() => undefined);
  }, []);
  const unclaimed = useRef(false);
  unclaimed.current = Boolean(directory?.unclaimed);
  const controls = useRef(new Map<string, CanvasWebViewHandle>());
  const homeSender = useRef<((command: MobileCommand) => void) | null>(null);
  const directoryOwner = useRef('Home');
  const [chatReturn, setChatReturn] = useState<ChatReturn | null>(null);
  const chatClosing = useRef(false);
  const accountScope = directory ? `${directory.userId}:${directory.workspaceId}` : '';
  useEffect(() => { if (chatReturn && chatReturn.scope !== accountScope) setChatReturn(null); }, [accountScope, chatReturn]);
  const [pendingNotification, setPendingNotification] = useState<string | null>(null);
  const pendingNotificationRef = useRef(pendingNotification);
  const present = useRef<((target: Presentation) => void) | null>(null);
  pendingNotificationRef.current = pendingNotification;
  const sendHome = useCallback((command: MobileCommand) => controls.current.get('Home')?.send(command), []);
  // A queued access request needs Home now, even while it waits behind the screen in front.
  const wakeHome = useCallback(() => recovery.wake(HOME_RENDERER), []);
  // The saved directory scopes saved pins until Home answers; requests it makes
  // still wait for Home, so nothing reaches an unloaded page.
  // Prepared sites follow the tabs, so a held tab keeps its staged site.
  const tabPins = useTabPins(directory ?? savedDirectory);
  const prepared = usePreparedCanvases(directory ?? savedDirectory, tabPins, sendHome, wakeHome, PREPARED_PINS);
  const openNotification = useCallback((data: unknown) => {
    const target = notificationTarget(data, APP_URL);
    if (!target) { void Notifications.clearLastNotificationResponseAsync().catch(() => undefined); return; }
    if (target.external) { void Linking.openURL(target.url).catch(() => Alert.alert('Unable to open notification', 'Try opening Rally in your browser.')); void Notifications.clearLastNotificationResponseAsync().catch(() => undefined); }
    else setPendingNotification(target.url);
  }, []);
  const notificationOpened = useCallback((url: string) => {
    if (pendingNotificationRef.current !== url) return;
    setPendingNotification(null);
    void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
  }, []);
  const notifications = useNotifications(directory, sendHome, openNotification);
  const receiveCrashEvent = useCrashReporting(directory, sendHome);
  useEffect(() => { void registerBackgroundSync(); }, []);
  // Home feeds every tab, so it refreshes on resume whichever screen is in front.
  // A newer web build marks Home stale; it reloads the next time it is hidden.
  const homeBuild = useRef<string | null>(null);
  const [homeStale, setHomeStale] = useState(false);
  const reportHomeBuild = useCallback((build: string | undefined) => { homeBuild.current = build ?? null; setHomeStale(false); }, []);
  useAppResume(() => {
    sendHome({ type: 'refresh' });
    if (!homeBuild.current) return;
    void deployedWebBuild(APP_URL).then((deployed) => { if (deployed && homeBuild.current && deployed !== homeBuild.current) setHomeStale(true); });
  });
  useEffect(() => {
    if (!pendingNotification || !directory || !rootNavigation.isReady()) return;
    showHomeTab(rootNavigation);
    // A canvas in this Organization opens as any tap on it does, in its pin's
    // tab when it has one. A message link (its chat) or another Organization
    // stays with Home's page.
    const presentation = notificationPresentation(pendingNotification, APP_URL, directory.workspaceId);
    if (presentation && present.current) {
      present.current(presentation);
      setPendingNotification(null);
      void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
      return;
    }
    setChatReturn(null);
    sendHome({ type: 'open-notification', url: pendingNotification });
  }, [Boolean(directory), pendingNotification, sendHome]);
  const signingIn = useRef(false);
  const [authEpoch, setAuthEpoch] = useState(0);
  const signIn = useCallback(async (web: CanvasWebViewHandle | null) => {
    if (signingIn.current) return;
    signingIn.current = true;
    receiveCrashEvent({ type: 'signed-out' });
    try {
      const proof = await systemSignIn(APP_URL, unclaimed.current);
      if (proof) web?.send({ type: 'sign-in-complete', proof });
    } catch { Alert.alert('Sign-in couldn’t finish', 'Please try again.'); }
    finally { signingIn.current = false; setAuthEpoch((value) => value + 1); }
  }, [receiveCrashEvent]);
  const signOut = useCallback(() => {
    setChatReturn(null); updateDirectory(null);
    controls.current.get('Home')?.reload();
  }, []);
  // Signed out, Home asks for an unclaimed account before offering sign-in
  // (`docs/unclaimed-accounts.md`): the Keychain secret restores one, or a
  // new secret with Apple's proofs makes one.
  const deviceSigningIn = useRef(false);
  const deviceSignIn = useCallback(async (web: CanvasWebViewHandle | null, forceProofs = false) => {
    if (!web || deviceSigningIn.current) return;
    deviceSigningIn.current = true;
    try {
      const request = await deviceSignInRequest(forceProofs);
      web.send(request ? { type: 'device-sign-in', request } : { type: 'device-sign-in-unavailable' });
    } catch { web.send({ type: 'device-sign-in-unavailable' }); }
    finally { deviceSigningIn.current = false; }
  }, []);
  const deviceProofsAsked = useRef(false);
  const deviceSignInEnded = useCallback((web: CanvasWebViewHandle | null, ok: boolean, code?: string) => {
    if (ok) { deviceProofsAsked.current = false; return; }
    // The secret went alone; the server wants Apple's proofs, once.
    if (code === 'device_attestation_required' && !deviceProofsAsked.current) { deviceProofsAsked.current = true; void deviceSignIn(web, true); return; }
    deviceProofsAsked.current = false;
    if (code === DEVICE_ALREADY_USED) void retireDeviceAccount().catch(() => undefined);
  }, [deviceSignIn]);
  const claimEnded = useCallback((ok: boolean, message?: string) => {
    if (ok) { void retireDeviceAccount().catch(() => undefined); return; }
    Alert.alert('Sign-in couldn’t finish', message ?? 'Please try again.');
  }, []);
  const offerSignIn = useCallback((message: string) => {
    Alert.alert('Sign in to continue', message, [
      { text: 'Not now', style: 'cancel' },
      { text: 'Sign in', onPress: () => { void signIn(controls.current.get('Home') ?? null); } },
    ]);
  }, [signIn]);
  // Settings sits over the tabs; what it opens happens in Home, so it returns
  // there first. A Settings page is Home's page, like the create flow.
  const showHome = useCallback(() => {
    setChatReturn(null);
    showHomeTab(rootNavigation);
  }, []);
  // Opening Settings hides Home, which is when a stale Home reloads, so these
  // go through Home's queue rather than into a page that may be loading.
  const sendHomeWhenReady = useCallback((command: MobileCommand) => (homeSender.current ?? sendHome)(command), [sendHome]);
  const openSettingsSection = useCallback((section: MobileSettingsSection) => { showHome(); sendHomeWhenReady({ type: 'settings', section }); }, [showHome, sendHomeWhenReady]);
  const accountCommand = useCallback((type: 'sign-out' | 'switch-workspace') => {
    receiveCrashEvent({ type: 'signed-out' });
    showHome();
    sendHomeWhenReady({ type });
  }, [showHome, sendHomeWhenReady, receiveCrashEvent]);
  const shownScope = (directory ?? savedDirectory) ? `${(directory ?? savedDirectory)!.userId}:${(directory ?? savedDirectory)!.workspaceId}` : null;
  const rememberedSite = useCallback((canvasId: string): NativeArtifact | null => {
    const site = rememberedSites[canvasId];
    return site && site.scope === shownScope ? { canvasId, resourceId: site.resourceId, version: site.version, openUrl: site.canonicalUrl, canonicalUrl: site.canonicalUrl } : null;
  }, [rememberedSites, shownScope]);
  const rememberSite = useCallback((access: NativeArtifact) => {
    if (!shownScope) return;
    setRememberedSites((sites) => {
      const known = sites[access.canvasId];
      if (known && known.scope === shownScope && known.resourceId === access.resourceId && known.version === access.version && known.canonicalUrl === access.canonicalUrl) return sites;
      return { ...sites, [access.canvasId]: { scope: shownScope, resourceId: access.resourceId, version: access.version, canonicalUrl: access.canonicalUrl } };
    });
  }, [shownScope]);
  const session = useMemo(() => ({ directoryOwner, chatReturn, setChatReturn, chatClosing, prepared, directory, updateDirectory, controls, homeSender, signIn, signOut, deviceSignIn, deviceSignInEnded, claimEnded, offerSignIn, authEpoch, notifications, notificationOpened, receiveCrashEvent, homeStale, reportHomeBuild, shownDirectory: directory ?? savedDirectory, tabPins, rememberedSite, rememberSite, claimStatusBar, releaseStatusBar, artifactTone: artifactStatusBar?.style, openSettingsSection, accountCommand, present }),
    [chatReturn, prepared, directory, savedDirectory, tabPins, updateDirectory, signIn, signOut, deviceSignIn, deviceSignInEnded, claimEnded, offerSignIn, authEpoch, notifications, notificationOpened, receiveCrashEvent, homeStale, reportHomeBuild, rememberedSite, rememberSite, claimStatusBar, releaseStatusBar, artifactStatusBar, openSettingsSection, accountCommand]);
  // Only under the floating header does the status bar sit over the artifact;
  // elsewhere it sits over a native bar and keeps the app's own style.
  const artifactHeader = useArtifactHeader();
  const theme = isDark ? DarkTheme : DefaultTheme;
  return <GestureHandlerRootView style={styles.fill}><SafeAreaProvider>
    <StatusBar style={(artifactHeader === 'floating' ? artifactStatusBar?.style : undefined) ?? (isDark ? 'light' : 'dark')} />
    <SessionContext value={session}>
      <ThemeProvider value={{ ...theme, colors: { ...theme.colors, background: colors.background, card: colors.surface, text: colors.text, primary: colors.accent, border: colors.line } }}>
        <SidebarDockProvider><CanvasStage>{children}</CanvasStage></SidebarDockProvider>
      </ThemeProvider>
    </SessionContext>
  </SafeAreaProvider></GestureHandlerRootView>;
}

/** The Settings route: the native list over the tabs. */
export function SettingsRoute() {
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const { directory, notifications, openSettingsSection, accountCommand, signIn, controls } = useSession();
  return <SettingsScreen directory={directory} notifications={notifications} openSection={openSettingsSection}
    switchOrganization={() => accountCommand('switch-workspace')} signOut={() => accountCommand('sign-out')}
    signIn={() => { navigation.goBack(); void signIn(controls.current.get('Home') ?? null); }}
    openDiagnostics={() => navigation.navigate('diagnostics')} />;
}

/**
 * The canvas stage, in the app shell above every route. Home's screen (its
 * page is the app's engine: socket, directory, chat, create) and the pinned
 * sites live here, not inside their tabs, so neither a native-tabs remount (a
 * pin added or removed changes the visible tabs) nor a root-layout change (the
 * split view giving way on a closed iPhone Duo) reloads them. Each tab route is
 * a frame that reports where it is and whether it is in front; the stage draws
 * the screen over it. Frames sit inside the safe area, so staged screens never
 * cover the native header, tab bar, rail or sidebar column drawn by the routes.
 * The floating header and the sidebar's edge pull live here for the same reason.
 */
function CanvasStage({ children }: { children: ReactNode }) {
  const { shownDirectory: directory, tabPins: pins, prepared, chatReturn, setChatReturn, chatClosing, artifactTone, controls, present: presentRef } = useSession();
  const dock = useSidebarDock();
  const scope = directory ? `${directory.userId}:${directory.workspaceId}` : '';
  const [images, setImages] = useState<Record<string, ImageSourcePropType>>({});
  const saveImage = useCallback((id: string, image: ImageSourcePropType) => setImages((current) => ({ ...current, [id]: image })), []);
  const [allocation, setAllocation] = useState<{ scope: string; slots: (string | null)[] }>({ scope: '', slots: [] });
  const slots = allocatePinSlots(allocation.scope === scope ? allocation.slots : [], pins, VISIBLE_PIN_COUNT);
  if (allocation.scope !== scope || slots.some((id, index) => id !== allocation.slots[index])) {
    setAllocation({ scope, slots });
  }
  // The pin routes stay declared; a pin fills a slot, keeps it while others
  // move, and an empty slot's tab is hidden.
  const routeCanvases = useMemo<Record<string, string | null>>(() => Object.fromEntries([[HOME_ROUTE, 'Home'], ...PIN_ROUTES.map((name, index) => [name, slots[index] ?? null])]), [slots.join(';')]);
  const tabs = ['Home', ...pins];
  const [stageFrames, setStageFrames] = useState<Record<string, StageFrame>>({});
  const [frontPin, setFrontPin] = useState<string | null>(null);
  const [browserPins, setBrowserPins] = useState<Record<string, string>>({});
  const [selectedPins, setSelectedPins] = useState<Record<string, string>>({});
  const [floating, setFloating] = useState<{ owner: string; actions: FloatingHeaderActions } | null>(null);
  const floatingHeader = useMemo(() => ({
    show: (owner: string, actions: FloatingHeaderActions) => setFloating({ owner, actions }),
    hide: (owner: string) => setFloating((current) => current?.owner === owner ? null : current),
  }), []);
  const pullX = useRef(new Animated.Value(0)).current;
  const [edge, setEdge] = useState<{ owner: string; target: EdgePullTarget } | null>(null);
  const sidebarEdge = useMemo(() => ({
    x: pullX,
    show: (owner: string, target: EdgePullTarget) => setEdge({ owner, target }),
    hide: (owner: string) => setEdge((current) => current?.owner === owner ? null : current),
  }), [pullX]);
  // Actions stay stable, so staged routes' effects rerun only on their own changes.
  const stageActions = useMemo(() => ({
    browser: (canvasId: string, resourceId: string) => setBrowserPins((pins) => ({ ...pins, [canvasId]: resourceId })),
    select: (canvasId: string, resourceId: string | null) => setSelectedPins((pins) => {
      if ((pins[canvasId] ?? null) === resourceId) return pins;
      const next = { ...pins };
      if (resourceId) next[canvasId] = resourceId; else delete next[canvasId];
      return next;
    }),
    frame: (canvasId: string, frame: StageFrame) => setStageFrames((frames) => {
      const known = frames[canvasId];
      return known && known.x === frame.x && known.y === frame.y && known.width === frame.width && known.height === frame.height ? frames : { ...frames, [canvasId]: frame };
    }),
    front: (canvasId: string, focused: boolean) => setFrontPin((front) => focused ? canvasId : front === canvasId ? null : front),
  }), []);
  const stage = useMemo(() => ({ ...stageActions, browserPins, selected: selectedPins }), [stageActions, browserPins, selectedPins]);
  const [home, setHome] = useState<HomeRegistration | null>(null);
  const [homeHeaderHidden, setHomeHeaderHidden] = useState(false);
  // Stable, so the route's effects do not rerun (and blur Home) when the header hides.
  const homeActions = useMemo(() => ({
    register: (registration: HomeRegistration) => setHome((current) => current && current.frame === registration.frame && current.navigation === registration.navigation && current.header === registration.header && current.focused === registration.focused && current.shown === registration.shown && current.route === registration.route ? current : registration),
    // A route that unmounts (a remount, a fold) leaves Home mounted behind it, unfocused.
    blur: (frame: object) => setHome((current) => current && current.frame === frame && (current.focused || current.shown) ? { ...current, focused: false, shown: false } : current),
    setHeaderHidden: setHomeHeaderHidden,
  }), []);
  const homeOpener = useRef<((target: Presentation) => void) | null>(null);
  const homeStage = useMemo(() => ({ ...homeActions, headerHidden: homeHeaderHidden, opener: homeOpener }), [homeActions, homeHeaderHidden]);
  /**
   * The one way a canvas opens, whatever was tapped: the dashboard, the
   * sidebar, a pin's own screen, a chat's View canvas or artifact card, a
   * notification. A pinned canvas shows in its tab, at the artifact named;
   * any other opens in Home. An open chat closes first, since the canvas is
   * what was asked for.
   */
  const closeHomeChat = useCallback(() => {
    Keyboard.dismiss();
    // Marked only when the close reaches Home's page: its leaving the chat is
    // what clears the mark, so a close that went nowhere must not leave it set.
    const page = controls.current.get('Home');
    if (page) { chatClosing.current = true; page.send({ type: 'close-chat' }); }
    setChatReturn(null);
  }, [controls, chatClosing, setChatReturn]);
  const live = useRef({ home, routeCanvases, chatReturn, browserPins, canvases: prepared.canvases });
  live.current = { home, routeCanvases, chatReturn, browserPins, canvases: prepared.canvases };
  const root = useNavigationContainerRef();
  const present = useCallback((target: Presentation) => {
    const { home: registration, routeCanvases: routes, chatReturn: chat, browserPins: handedOff, canvases } = live.current;
    if (chat) closeHomeChat();
    // The canvas's tab may have Settings left open over it.
    returnTabsToCanvas(root);
    const slot = pinSlotFor(target.canvasId, routes, PIN_ROUTES);
    if (!slot) {
      registration?.navigation.navigate(HOME_ROUTE);
      homeOpener.current?.(target);
      return;
    }
    registration?.navigation.navigate(slot);
    if (!target.artifactId) return;
    const canvas = canvases[target.canvasId];
    const artifact = canvas?.artifacts?.find((item) => item.resourceId === target.artifactId);
    // A pin whose page is showing (handed off, or kept once it drew browser
    // content) picks in that page. One the browser will render but has not
    // mounted yet opens at the artifact when it does. A staged pin switches
    // sites natively and hands a file to the browser renderer.
    const page = controls.current.get(target.canvasId);
    if (page) page.send({ type: 'open', id: target.canvasId, pinned: true, artifactId: target.artifactId });
    else if (!canvas || handedOff[target.canvasId]) stageActions.browser(target.canvasId, target.artifactId);
    else if (target.artifactId === canvas.resourceId) stageActions.select(target.canvasId, null);
    else if (artifact?.kind === 'site') stageActions.select(target.canvasId, target.artifactId);
    else if (artifact) stageActions.browser(target.canvasId, target.artifactId);
  }, [controls, closeHomeChat, stageActions, root]);
  useLayoutEffect(() => { presentRef.current = present; return () => { if (presentRef.current === present) presentRef.current = null; }; }, [present, presentRef]);
  // Staged views are placed in window coordinates, less this layer's own origin.
  const layer = useRef<ComponentRef<typeof View>>(null);
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  // A pin the browser renders draws in its own tab, not the stage, so it
  // reports no frame; its screen fills the window under the hidden header.
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const floatingFrame = floating ? stageFrames[floating.owner] ?? { x: 0, y: 0, width: windowWidth, height: windowHeight } : undefined;
  return <FloatingHeaderContext value={floatingHeader}><SidebarEdgeContext value={sidebarEdge}><PinStageContext value={stage}><HomeStageContext value={homeStage}>
    <CanvasRoutesContext value={routeCanvases}><TabPinsContext value={pins}><TabImagesContext value={images}>
      <EdgePull x={pullX} target={edge?.target ?? null} enabled={Platform.OS === 'ios' && !dock.docked} style={styles.fill}>
        {children}
        <View ref={layer} collapsable={false} pointerEvents="box-none" style={StyleSheet.absoluteFill}
          onLayout={() => layer.current?.measureInWindow((x, y) => setOrigin((known) => known.x === x && known.y === y ? known : { x, y }))}>
          {home && <HomeStage registration={home} frame={stageFrames.Home} origin={origin} headerHidden={homeHeaderHidden} />}
          <PinStage canvases={prepared.canvases} frames={stageFrames} front={frontPin} handedOff={browserPins} origin={origin} />
          {floating && floatingFrame && !chatReturn && <View pointerEvents="box-none"
            style={{ position: 'absolute', left: floatingFrame.x - origin.x, top: floatingFrame.y - origin.y, width: floatingFrame.width, height: floatingFrame.height }}>
            {/* The provider fills the frame: it must pass touches through to the artifact. */}
            <SafeAreaProvider style={styles.passThrough}><FloatingHeader actions={floating.actions} tone={artifactTone} /></SafeAreaProvider>
          </View>}
        </View>
      </EdgePull>
      {Object.values(prepared.canvases).map((canvas) => <PrepareArtifactSession key={`${scope}:${canvas.canvasId}:${canvas.resourceId}`} canvas={canvas} scope={scope} />)}
      {tabs.map((id) => <TabIconAsset key={id} id={id} canvas={directory?.canvases.find((canvas) => canvas.id === id)} save={saveImage} />)}
    </TabImagesContext></TabPinsContext></CanvasRoutesContext>
  </HomeStageContext></PinStageContext></SidebarEdgeContext></FloatingHeaderContext>;
}

/** The tabs layout (`app/(main)/(tabs)/_layout.tsx`): Home and the pinned
 * canvases as native tabs. Their screens are staged in `CanvasStage`. */
export function CanvasTabs() {
  // Tabs draw from the saved directory until Home answers, so pins show at launch.
  const { shownDirectory: directory, controls, chatReturn } = useSession();
  const routeCanvases = useContext(CanvasRoutesContext);
  const tabPins = useContext(TabPinsContext);
  const images = useContext(TabImagesContext);
  const { colors } = useTheme();
  return <NativeTabs hidden={!directory || Boolean(chatReturn)}
    // No preferredPlacement: setting it turns on the tab bar's own sidebar,
    // which iPad offers beside the split view's sidebar column. iOS still
    // moves the tab bar into iPhone Duo's side rail.
    indicatorColor={colors.selected}
    backgroundColor={Platform.OS === 'android' ? colors.surface : undefined}
    screenListeners={({ route, navigation }) => ({ tabPress: () => {
      // Home plays on every press (it still resets to the dashboard); a pinned tab in front does nothing.
      if (route.name === HOME_ROUTE) { playHaptic('medium'); controls.current.get('Home')?.send({ type: 'home' }); }
      else if (!navigation.isFocused()) playHaptic('light');
    } })}>
    <NativeTabs.Trigger name={HOME_ROUTE} accessibilityLabel="Home">
      {images.Home ? <NativeTabs.Trigger.Icon src={images.Home} renderingMode="original" /> : <NativeTabs.Trigger.Icon sf="house" />}
      <NativeTabs.Trigger.Label hidden>Home</NativeTabs.Trigger.Label>
    </NativeTabs.Trigger>
    {/* Slots keep their canvases (so a pin change moves no screen), but the
        bar shows them in the directory's pin order, then the empty slots. */}
    {pinSlotOrder(PIN_ROUTES, routeCanvases, tabPins).map((name) => {
      const id = routeCanvases[name];
      const title = id ? directory?.canvases.find((canvas) => canvas.id === id)?.title || 'Canvas' : 'Canvas';
      const image = id ? images[id] : undefined;
      return <NativeTabs.Trigger key={name} name={name} hidden={!id} accessibilityLabel={title}>
        {image ? <NativeTabs.Trigger.Icon src={image} renderingMode="original" /> : <NativeTabs.Trigger.Icon sf="square.grid.2x2" />}
        <NativeTabs.Trigger.Label hidden>{title}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>;
    })}
  </NativeTabs>;
}

/** Home's tab route: a frame over which `CanvasStage` draws Home's screen. It
 * lends that screen its navigation and focus, and keeps the header height
 * known for the staged views. The frame takes the whole safe area, below the
 * header and above the tab bar, so Home never covers native chrome; while Home
 * shows an artifact under the floating header, the frame runs under the status
 * bar like a pinned site's. */
export function HomeRoute() {
  const { navigation, route, header } = useTabScreenProps();
  const focused = useIsFocused();
  useArtifactHeaderHeight();
  const home = useContext(HomeStageContext);
  const stage = useContext(PinStageContext);
  // This frame's identity: a remount can hand the next frame the same navigation object.
  const [instance] = useState(() => ({}));
  const shown = useTabShown(focused);
  useLayoutEffect(() => { home.register({ navigation, route, header, focused, shown, frame: instance }); }, [home.register, navigation, route, header, focused, shown, instance]);
  useEffect(() => () => home.blur(instance), [home.blur, instance]);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const measure = useCallback(() => frame.current?.measureInWindow((x, y, width, height) => {
    if (width > 0 && height > 0) stage.frame('Home', { x, y, width, height });
  }), [stage.frame]);
  // A header across the top (not iPhone Duo's side rail) is cleared, unless it
  // gives way to the floating one over an artifact.
  const artifactHeader = useArtifactHeader();
  const clearsHeader = artifactHeader !== 'rail' && !home.headerHidden;
  useEffect(() => { if (focused) measure(); }, [focused, measure, clearsHeader]);
  return <SafeAreaView edges={{ top: clearsHeader, left: true, right: true, bottom: true }}>
    <View ref={frame} collapsable={false} style={styles.fill} onLayout={measure} />
  </SafeAreaView>;
}

/** Home's screen, staged over Home's frame and kept mounted for the app's life. */
function HomeStage({ registration, frame, origin, headerHidden }: { registration: HomeRegistration; frame: StageFrame | undefined; origin: { x: number; y: number }; headerHidden: boolean }) {
  const { width, height } = useWindowDimensions();
  const known = useKnownHeaderHeight();
  const { setHeaderHidden } = useContext(HomeStageContext);
  const placement = useStagePlacement(frame ?? { x: 0, y: 0, width, height }, origin);
  const visible = registration.shown && frame !== undefined;
  return <View collapsable={false} pointerEvents={visible ? 'auto' : 'none'}
    accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    style={[placement.style, { opacity: visible ? 1 : 0 }]}>
    <CanvasScreenBody navigation={registration.navigation} route={registration.route} header={registration.header} focused={registration.focused} canvasId="Home"
      // Below the header the frame already clears it; under the floating header it does not.
      headerHeight={headerHidden ? known : 0} bottomReach={placement.reach} onHeaderHidden={setHeaderHidden} />
  </View>;
}

/**
 * Every hosted tab-bar pin's artifact, loaded from launch so a tab tap shows a
 * page already drawn. iOS creates a WKWebView only once its view is in a
 * window, and a native tab's content is not until the tab is first shown, so
 * the views live here, beside the tabs, instead of inside them. Each tab is an
 * empty frame that reports its rectangle; the pin in front is placed over it,
 * and the rest stay attached at zero opacity with touches and accessibility
 * off. Hidden pins recover after the screen in front (`recovery-order.ts`).
 */
function PinStage({ canvases, frames, front, handedOff, origin }: { canvases: Record<string, PreparedCanvas>; frames: Record<string, StageFrame>; front: string | null; handedOff: Record<string, string>; origin: { x: number; y: number } }) {
  // Start loading after the first frame, so the dashboard draws first.
  const [started, setStarted] = useState(false);
  useEffect(() => { const frame = requestAnimationFrame(() => setStarted(true)); return () => cancelAnimationFrame(frame); }, []);
  // Every pinned tab shares one geometry; until one has reported, use the screen.
  // Home's frame differs (it clears the header), so it is not a stand-in.
  const { width, height } = useWindowDimensions();
  const fallback = Object.entries(frames).find(([id]) => id !== 'Home')?.[1] ?? { x: 0, y: 0, width, height };
  return <>
    {started && Object.values(canvases).filter((canvas) => !handedOff[canvas.canvasId]).map((canvas) => <StagedPin key={canvas.canvasId} canvas={canvas}
      frame={frames[canvas.canvasId] ?? fallback} origin={origin} visible={front === canvas.canvasId} />)}
  </>;
}

function StagedPin({ canvas, frame, origin, visible }: { canvas: PreparedCanvas; frame: StageFrame; origin: { x: number; y: number }; visible: boolean }) {
  const { prepared, claimStatusBar, releaseStatusBar } = useSession();
  const { colors } = useTheme();
  const knownHeight = useKnownHeaderHeight();
  // A frame below a native header across the top (iPad) already clears it.
  const headerHeight = useArtifactHeader() === 'top' ? 0 : knownHeight;
  const placement = useStagePlacement(frame, origin);
  const [pageBackground, setPageBackground] = useState<string | null>(null);
  const owner = `pin:${canvas.canvasId}`;
  useEffect(() => {
    if (visible && pageBackground) claimStatusBar(owner, pageBackground);
    else releaseStatusBar(owner);
  }, [visible, pageBackground, owner, claimStatusBar, releaseStatusBar]);
  useEffect(() => () => releaseStatusBar(owner), [owner, releaseStatusBar]);
  const stage = useContext(PinStageContext);
  // A canvas with several artifacts opens its preferred site, as the browser
  // host would; its picker switches sites natively and hands a plain file,
  // which needs the browser inspector, to the browser renderer.
  // The selection lives in the stage, so a presentation from anywhere can choose it.
  const selected = stage.selected[canvas.canvasId] ?? null;
  const chosen = canvas.artifacts?.find((artifact) => artifact.resourceId === selected && artifact.kind === 'site');
  const shown = useMemo(() => chosen ? { ...canvas, resourceId: chosen.resourceId, version: chosen.version } : canvas, [canvas, chosen]);
  const picker = (canvas.artifacts?.length ?? 0) > 1;
  const choose = useCallback((artifact: PreparedArtifact) => {
    if (artifact.kind === 'site') stage.select(canvas.canvasId, artifact.resourceId === canvas.resourceId ? null : artifact.resourceId);
    else stage.browser(canvas.canvasId, artifact.resourceId);
  }, [canvas.canvasId, canvas.resourceId, stage.browser, stage.select]);
  const { access, failed, attempt, retry } = usePreparedSiteAccess(shown, prepared.sessions, prepared.open, ARTIFACT_DOMAIN);
  // A tap on a pin already drawn costs one frame; one still loading is timed
  // from the tap to its first presentation.
  const presented = useRef(false);
  const tappedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!visible) return;
    const start = performance.now();
    if (!presented.current) { tappedAt.current = start; return; }
    const next = requestAnimationFrame(() => recordTiming('pin_tap_to_artifact', performance.now() - start));
    return () => cancelAnimationFrame(next);
  }, [visible]);
  const onPresented = useCallback(() => {
    presented.current = true;
    if (tappedAt.current === null) return;
    recordTiming('pin_tap_to_artifact', performance.now() - tappedAt.current);
    tappedAt.current = null;
  }, []);
  return <View collapsable={false} pointerEvents={visible ? 'auto' : 'none'}
    accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    style={[placement.style, { opacity: visible ? 1 : 0, backgroundColor: colors.background }]}>
    <View style={[StyleSheet.absoluteFill, picker && { top: headerHeight + ARTIFACT_PICKER_HEIGHT }]}>
      {access && <ArtifactView appUrl={APP_URL} key={`${access.resourceId}:${access.version}:${attempt}`} access={access} background={colors.background} topInset={picker ? 0 : headerHeight + 12} bottomInset={placement.reach} focused={visible} onRetry={retry} onPresented={onPresented} onBackground={setPageBackground} />}
      {(!access || failed) && visible && <Loading failed={failed} retry={retry} />}
    </View>
    {picker && <ArtifactPicker artifacts={canvas.artifacts!} selected={shown.resourceId} onSelect={choose} top={headerHeight} />}
  </View>;
}

function PrepareArtifactSession({ canvas, scope }: { canvas: PreparedCanvas; scope: string }) {
  const { prepared } = useSession();
  const [access, setAccess] = useState<NativeArtifact | null>(null);
  useEffect(() => {
    let active = true;
    void prepared.open(canvas).then((artifact) => {
      if (active && artifact && trustedArtifact(artifact, ARTIFACT_DOMAIN)) setAccess(artifact);
    });
    return () => { active = false; };
  }, [canvas.canvasId, canvas.resourceId, prepared.open]);
  return access ? <ArtifactSessionPreparation access={access} onReady={() => prepared.rememberSession(scope, access)} /> : null;
}

/** A pin slot's canvas: the one `CanvasTabs` assigned to it, or back to Home when it empties. */
export function PinSlotRoute() {
  const props = useTabScreenProps();
  const root = useNavigationContainerRef();
  const canvasId = useContext(CanvasRoutesContext)[props.route.name];
  const focused = useIsFocused();
  const previousCanvas = useRef(canvasId);
  useEffect(() => {
    if (focused && (!canvasId || previousCanvas.current !== canvasId)) { returnTabsToCanvas(root); props.navigation.navigate(HOME_ROUTE); }
    previousCanvas.current = canvasId;
  }, [canvasId, focused, props.navigation, root]);
  return canvasId ? <PinnedCanvasRoute key={canvasId} {...props} canvasId={canvasId} /> : null;
}

function TabIconAsset({ id, canvas, save }: { id: string; canvas?: CanvasSummary; save: (id: string, image: ImageSourcePropType) => void }) {
  const onImage = useCallback((image: ImageSourcePropType) => save(id, image), [id, save]);
  return <NativeTabIcon canvas={canvas} onImage={onImage} />;
}
function useKeyboardVisible() {
  const { authEpoch } = useSession();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    const show = (event: KeyboardEvent) => setVisible(event.endCoordinates.height > 0);
    const listeners = [Keyboard.addListener('keyboardWillShow', show), Keyboard.addListener('keyboardDidShow', show), Keyboard.addListener('keyboardDidHide', () => setVisible(false))];
    return () => listeners.forEach((listener) => listener.remove());
  }, [authEpoch]);
  return visible;
}

function HeaderButton({ kind, label, onPress }: { kind: 'menu' | 'chat' | 'create' | 'close'; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  const Icon = kind === 'menu' ? Menu : kind === 'chat' ? MessageCircle : kind === 'create' ? Plus : X;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ padding: 10, opacity: pressed ? 0.5 : 1 })}><Icon size={24} color={colors.text} /></Pressable>;
}

function useChatNavigation(navigation: TabScreenProps['navigation'], header: TabScreenProps['header'], returnCanvas: string) {
  const { controls, directory, chatReturn, setChatReturn, chatClosing } = useSession();
  const routeCanvases = useContext(CanvasRoutesContext);
  const root = useNavigationContainerRef();
  const openChat = useCallback((id: string, title: string) => {
    if (!directory) return;
    if (!directory.inlineChat) {
      header.navigate('conversation', { id, title, workspacePath: directory.workspacePath });
      return;
    }
    chatClosing.current = false;
    setChatReturn({ scope: `${directory.userId}:${directory.workspaceId}`, canvas: returnCanvas });
    controls.current.get('Home')?.send({ type: 'open-chat', id });
    returnTabsToCanvas(root);
    navigation.navigate(HOME_ROUTE);
  }, [controls, chatClosing, directory, navigation, header, returnCanvas, setChatReturn, root]);
  const closeChat = useCallback(() => {
    Keyboard.dismiss();
    const page = controls.current.get('Home');
    if (page) { chatClosing.current = true; page.send({ type: 'close-chat' }); }
    // Slots are fixed routes: the canvas may have been unpinned, or another
    // pin may hold its old slot, so return to its slot now or to Home.
    const slot = chatReturn ? pinSlotFor(chatReturn.canvas, routeCanvases, PIN_ROUTES) : null;
    setChatReturn(null);
    returnTabsToCanvas(root);
    navigation.navigate(slot ?? HOME_ROUTE);
  }, [chatReturn, chatClosing, controls, navigation, routeCanvases, setChatReturn, root]);
  return { openChat, closeChat, chatReturn };
}

/** A canvas screen inside its own tab route (a pin whose artifact the browser renders). */
export function CanvasScreen(props: TabScreenProps & { canvasId?: string; artifactId?: string; onContentReady?: () => void }) {
  const focused = useIsFocused();
  const headerHeight = useArtifactHeaderHeight();
  return <CanvasScreenBody {...props} focused={focused} headerHeight={headerHeight} />;
}

/** A canvas's browser page and the native views over it. Its route supplies
 * navigation, focus and the header height it lays out under: Home's comes from
 * Home's frame (`HomeStage`), a browser-rendered pin's from its own route. */
function CanvasScreenBody({ route, navigation, header, focused, headerHeight, bottomReach = 0, canvasId: assignedCanvasId, artifactId, onContentReady, onHeaderHidden }: TabScreenProps & {
  /** How far the staged screen runs below its frame (`stageBottomReach`). Its
   * safe area insets the rest of the screen; artifacts reach the edge and pad
   * their pages instead, unless the keyboard is up. */
  bottomReach?: number;
  focused: boolean; headerHeight: number; canvasId?: string; artifactId?: string; onContentReady?: () => void; onHeaderHidden?: (hidden: boolean) => void;
}) {
  const floatingHeader = useContext(FloatingHeaderContext);
  const { directory, updateDirectory, controls, homeSender, signIn, signOut, deviceSignIn, deviceSignInEnded, claimEnded, offerSignIn, notifications, notificationOpened, receiveCrashEvent, prepared, setChatReturn, chatClosing, directoryOwner, homeStale, reportHomeBuild, shownDirectory, rememberedSite, rememberSite, claimStatusBar, releaseStatusBar, present } = useSession();
  const homeStage = useContext(HomeStageContext);
  const { colors } = useTheme();
  const canvasId = assignedCanvasId ?? route.name;
  const tabs = navigation;
  const { openChat, closeChat, chatReturn } = useChatNavigation(navigation, header, assignedCanvasId ?? route.name);
  const home = canvasId === 'Home';
  useLayoutEffect(() => { if (focused) directoryOwner.current = canvasId; }, [focused, canvasId, directoryOwner]);
  const network = useNetworkState();
  const artifactHeader = useArtifactHeader();
  const dock = useSidebarDock();
  const web = useRef<CanvasWebViewHandle>(null);
  const [url, setUrl] = useState(() => {
    if (home) return HOME_URL;
    if (!shownDirectory) return START_URL;
    const initial = new URL(mobileUrl(APP_URL, shownDirectory.workspacePath));
    initial.hash = `/canvases/${encodeURIComponent(canvasId)}?tab=1${artifactId ? `&artifact=${encodeURIComponent(artifactId)}` : ''}`;
    return initial.href;
  });
  const [snapshot, setSnapshot] = useState<MobileSnapshot | null>(null);
  const [artifacts, setArtifacts] = useState<Record<string, NativeArtifact>>({});
  // A canvas opened from the dashboard on a remembered cookie, shown before Home
  // has navigated to it; Home's own view takes over once it reports one.
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const renewing = useRef(new Set<string>());
  const [ready, setReady] = useState(false);
  const [contentReady, setContentReady] = useState(false);
  // The page drew a screen of its own outside an organization (the organization picker).
  const [pageScreen, setPageScreen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sidebar, setSidebar] = useState(false);
  const keyboardVisible = useKeyboardVisible();
  const artifactReach = keyboardVisible ? 0 : bottomReach;
  const scope = useRef<string | null>(null);
  const snapshotSeen = useRef(false);
  // Commands wait until the page answers with a snapshot: `ready` comes from
  // the bridge before the signed-in page installs its command listener, and a
  // terminated page answers nothing until it reloads.
  const queued = useRef<MobileCommand[]>([]);
  const [answering, setAnswering] = useState(false);
  // Read at send time: a reload clears it before the page reports loading.
  const answeringNow = useRef(answering);
  answeringNow.current = answering;
  const [opening, setOpening] = useState<string | null>(null);
  const sendHome = useCallback((command: MobileCommand) => {
    if (answeringNow.current) web.current?.send(command);
    else queued.current.push(command);
  }, []);
  useEffect(() => {
    if (!home) return;
    homeSender.current = sendHome;
    return () => { homeSender.current = null; };
  }, [home, sendHome, homeSender]);
  useEffect(() => {
    if (!answering || queued.current.length === 0) return;
    for (const command of queued.current.splice(0)) web.current?.send(command);
  }, [answering]);
  const root = useNavigationContainerRef();
  const send = useCallback((command: MobileCommand) => {
    if (command.type === 'open') { present.current?.({ canvasId: command.id, artifactId: command.artifactId }); return; }
    if (command.type === 'pin' || command.type === 'reorder' || command.type === 'refresh' || command.type === 'load-more') {
      // Android can pause rendering in an inactive tab's WebView. Keep pin
      // acknowledgments on the visible page so the directory updates promptly.
      web.current?.send(command);
      return;
    }
    if (command.type === 'sign-out' || command.type === 'switch-workspace') receiveCrashEvent({ type: 'signed-out' });
    if (command.type === 'home' || command.type === 'create' || command.type === 'switch-workspace' || command.type === 'sign-out') { if (chatReturn) closeChat(); returnTabsToCanvas(root); tabs?.navigate(HOME_ROUTE); }
    controls.current.get('Home')?.send(command);
  }, [controls, tabs, present, receiveCrashEvent, chatReturn, closeChat, root]);
  const receive = useCallback((event: MobileEvent) => {
    if (home && prepared.receive(event)) return;
    if (event.type === 'notification-opened') { notificationOpened(event.url); return; }
    notifications.receive(event);
    if (home) receiveCrashEvent(event);
    if (event.type === 'sign-in') {
      // Opened at a saved organization the account may no longer reach: the
      // page reads that as signed out. Retry once from the plain start first.
      if (home && url !== START_URL && !snapshotSeen.current) { saveDirectory(null); setUrl(START_URL); return; }
      if (home) void signIn(web.current);
      else { tabs?.navigate(HOME_ROUTE); signOut(); }
      return;
    }
    if (home && event.type === 'ready') reportHomeBuild(event.build);
    if (event.type === 'screen-ready') setPageScreen(true);
    setReady(true); setFailed(false);
    if (mobileContentReady(event)) setContentReady(true);
    if (event.type === 'open-canvas') present.current?.({ canvasId: event.id, artifactId: event.artifactId });
    if (event.type === 'artifact') {
      if (!trustedArtifact(event.artifact, ARTIFACT_DOMAIN)) { setFailed(true); return; }
      const fresh = event.artifact;
      const renewal = renewing.current.delete(fresh.canvasId);
      setArtifacts((current) => ({ ...current, [fresh.canvasId]: acceptFreshAccess(current[fresh.canvasId], fresh, renewal) }));
    }
    if (event.type === 'artifact-unavailable') setArtifacts((current) => {
      if (current[event.canvasId]?.resourceId !== event.resourceId) return current;
      const next = { ...current }; delete next[event.canvasId]; return next;
    });
    if (event.type === 'snapshot') {
      snapshotSeen.current = true;
      setAnswering(true);
      if (event.snapshot.view !== 'home') { setOpening(null); setOptimistic(null); }
      const nextScope = `${event.snapshot.userId}:${event.snapshot.workspaceId}`;
      if (scope.current !== nextScope) { scope.current = nextScope; setArtifacts({}); setOptimistic(null); }
      setSnapshot(event.snapshot);
      if (!event.snapshot.loading && (event.snapshot.view === 'conversation' || event.snapshot.artifactId)) onContentReady?.();
      // A newly visited tab has no directory until its socket's first sync.
      // That loading snapshot must not remove the existing native routes.
      if (directoryOwner.current === canvasId && !event.snapshot.loading) updateDirectory(event.snapshot);
    }
    if (event.type === 'signed-out') {
      setArtifacts({}); setSnapshot(null); setSidebar(false);
      if (home) { updateDirectory(null); void deviceSignIn(web.current); } else signOut();
    }
    if (home && event.type === 'device-sign-in-result') deviceSignInEnded(web.current, event.ok, event.code);
    if (home && event.type === 'claim-result') claimEnded(event.ok, event.message);
    if (event.type === 'sign-in-required') offerSignIn(event.message);
  }, [directoryOwner, home, url, reportHomeBuild, tabs, present, canvasId, signIn, signOut, deviceSignIn, deviceSignInEnded, claimEnded, offerSignIn, updateDirectory, notifications.receive, notificationOpened, receiveCrashEvent, prepared.receive, onContentReady]);
  useEffect(() => {
    const registry = controls.current;
    const handle = web.current;
    if (handle) registry.set(canvasId, handle);
    return () => { if (registry.get(canvasId) === handle) registry.delete(canvasId); };
  }, [controls, canvasId]);
  const previousConnection = useRef(network.isConnected);
  useEffect(() => {
    const reconnected = previousConnection.current === false && network.isConnected;
    previousConnection.current = network.isConnected;
    if (focused && ready && reconnected) web.current?.send({ type: 'refresh' });
  }, [focused, ready, network.isConnected]);

  // A chat always sits over its canvas and closes back to it. One Home arrived
  // at by itself (the create flow, a notification, an empty canvas) has no tab
  // to return to, so it is marked here, and its close presents the canvas once
  // the canvas has an artifact to show (else the dashboard, as before).
  const conversationCanvas = snapshot?.view === 'conversation' ? snapshot.canvasId : null;
  const conversationArtifact = snapshot?.view === 'conversation' ? snapshot.artifactId : null;
  useEffect(() => {
    if (!home || !directory) return;
    if (!conversationCanvas) {
      chatClosing.current = false;
      if (chatReturn?.auto) setChatReturn(null);
      return;
    }
    if (!chatReturn && !chatClosing.current && focused) setChatReturn({ scope: `${directory.userId}:${directory.workspaceId}`, canvas: 'Home', auto: true });
  }, [home, directory, conversationCanvas, chatReturn, focused, chatClosing, setChatReturn]);
  const closeConversation = useCallback(() => {
    if (chatReturn?.auto && conversationCanvas && conversationArtifact) present.current?.({ canvasId: conversationCanvas });
    else closeChat();
  }, [chatReturn?.auto, conversationCanvas, conversationArtifact, present, closeChat]);
  useEffect(() => {
    if (!home || !focused || !chatReturn) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { closeConversation(); return true; });
    return () => back.remove();
  }, [home, focused, chatReturn, closeConversation]);
  // Home is refreshed once for the whole app on resume; other shells refresh themselves.
  useAppResume(() => { if (!home && focused && ready) web.current?.send({ type: 'refresh' }); });
  const shownArtifact = (access: NativeArtifact) => optimistic === access.canvasId
    || (snapshot?.view === 'artifact' && snapshot.canvasId === access.canvasId && snapshot.artifactId === access.resourceId);
  const frontArtifact = Object.values(artifacts).find(shownArtifact);
  const hosted = frontArtifact !== undefined;
  // The shell draws the artifact picker over every canvas with several, as over
  // a pin; the page then draws none. An older page sends no list and keeps its own.
  const pickerArtifacts = snapshot?.view === 'artifact' && !(home && chatReturn) && (snapshot.artifacts?.length ?? 0) > 1 ? snapshot.artifacts! : null;
  const pickerHeight = pickerArtifacts ? ARTIFACT_PICKER_HEIGHT : 0;
  const choosePickerArtifact = useCallback((artifact: PreparedArtifact) => {
    if (snapshot?.canvasId) web.current?.send({ type: 'open', id: snapshot.canvasId, pinned: !home, artifactId: artifact.resourceId });
  }, [snapshot?.canvasId, home]);
  const [pageBackgrounds, setPageBackgrounds] = useState<Record<string, string>>({});
  // Header items are native views: rebuild them only when what they show changes.
  const view = snapshot?.view;
  const viewCanvas = snapshot?.canvasId;
  const viewTitle = snapshot?.title ?? '';
  useEffect(() => {
    if (!home || !focused || chatReturn || view !== 'settings') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { sendHome({ type: 'home' }); header.navigate('settings'); return true; });
    return () => back.remove();
  }, [home, focused, chatReturn, view, sendHome, header]);
  const signedIn = Boolean(directory);
  // Home's dashboard is native: shown from the saved directory before the page
  // answers, and whenever the page is on its own dashboard. The page stays
  // mounted behind it for the socket, chat, create and canvases it opens.
  const showDashboard = dashboardVisible({ home, chatOpen: Boolean(chatReturn), opening: opening !== null || optimistic !== null, snapshot,
    savedDashboard: Boolean(shownDirectory && (shownDirectory.unclaimed || shownDirectory.canvases.length + (shownDirectory.sharedElsewhere?.length ?? 0) > 0)), pageScreen });
  useEffect(() => home ? navigation.addListener('tabPress', () => { setOpening(null); setOptimistic(null); }) : undefined, [home, navigation]);
  // The dashboard is native, so launch is timed to its first draw with canvases.
  useEffect(() => {
    if (!showDashboard || !shownDirectory || dashboardTimed) return;
    const frame = requestAnimationFrame(() => {
      if (dashboardTimed) return;
      dashboardTimed = true;
      recordTiming('launch_to_dashboard', performance.now() - JS_STARTED);
    });
    return () => cancelAnimationFrame(frame);
  }, [showDashboard, shownDirectory]);
  // A stale Home reloads only where nobody sees its page: off screen, or under
  // the native dashboard, which keeps drawing from the directory meanwhile. An
  // open inline chat, create flow or canvas lives in the page and is never cut.
  useEffect(() => {
    if (!home || !homeStale || (focused && !showDashboard)) return;
    answeringNow.current = false; setAnswering(false);
    web.current?.reload();
  }, [home, homeStale, focused, showDashboard]);
  // How Home opens a canvas without a tab of its own; `present` decides which
  // canvases those are.
  const openInHome = useCallback(({ canvasId: id, artifactId }: Presentation) => {
    setOpening(id);
    sendHome({ type: 'open', id, pinned: false, artifactId });
    // Canonical-first: a canvas whose site this account has opened before shows
    // at once on its cookie, without waiting for Home to mint and redeem access.
    const known = rememberedSite(id);
    if (known && trustedArtifact(known, ARTIFACT_DOMAIN) && (!artifactId || artifactId === known.resourceId)) {
      setArtifacts((current) => ({ ...current, [id]: current[id]?.resourceId === known.resourceId ? current[id]! : known }));
      setOptimistic(id);
    }
  }, [sendHome, rememberedSite]);
  useLayoutEffect(() => {
    if (!home) return;
    const opener = homeStage.opener;
    opener.current = openInHome;
    return () => { if (opener.current === openInHome) opener.current = null; };
  }, [home, homeStage.opener, openInHome]);
  const openFromDashboard = useCallback((id: string) => present.current?.({ canvasId: id }), [present]);
  const createFromDashboard = useCallback(() => { setOpening('create'); sendHome({ type: 'create' }); }, [sendHome]);
  const marketplaceFromDashboard = useCallback(() => { setOpening('create'); sendHome({ type: 'create', marketplace: true }); }, [sendHome]);
  // Home switches Organization and opens it there, as for a notification's link.
  const openElsewhereFromDashboard = useCallback((canvas: SharedElsewhereSummary) => {
    setOpening(canvas.id);
    sendHome({ type: 'open-elsewhere', region: canvas.organization.region, workspaceId: canvas.organization.id, canvasId: canvas.id });
  }, [sendHome]);
  // The edge pull opens the sidebar wherever its header button does.
  const openSidebar = useCallback(() => setSidebar(true), []);
  const edgePull = useSidebarEdge(canvasId, focused && signedIn, openSidebar);
  // A wide window docks one sidebar beside every screen; the drawer gives way to it.
  useEffect(() => { if (dock.docked) setSidebar(false); }, [dock.docked]);
  const sidebarContent = useMemo(() => directory ? {
    snapshot: { ...directory, ...snapshot, ...{ canvases: directory.canvases, pins: directory.pins, pinBusy: directory.pinBusy, pinError: directory.pinError, googleConnect: directory.googleConnect }, tabId: home ? null : canvasId },
    send, openSettings: () => header.navigate('settings'), signIn: () => { void signIn(controls.current.get('Home') ?? null); },
  } : null, [directory, snapshot, home, canvasId, send, header, signIn, controls]);
  useDockedSidebarContent(canvasId, focused, sidebarContent);
  useEffect(() => {
    if (!focused) return;
    const front = frontArtifact;
    const chatCanvas = front?.canvasId ?? (view === 'artifact' ? viewCanvas : undefined);
    const chat = chatCanvas ? () => openChat(chatCanvas, viewTitle) : undefined;
    // A Settings page Home shows closes back to the native Settings list.
    const settingsPage = home && view === 'settings';
    const closeSettings = () => { sendHome({ type: 'home' }); header.navigate('settings'); };
    const close = home && chatReturn ? closeConversation : settingsPage ? closeSettings : undefined;
    const closeLabel = settingsPage && !chatReturn ? 'Back to settings' : 'Close conversation';
    // Docked, the button hides and shows the split view's sidebar column.
    const menu = dock.docked ? dock.toggle : () => setSidebar(true);
    const menuLabel = !dock.docked ? 'Open sidebar' : dock.shown ? 'Hide sidebar' : 'Show sidebar';
    const create = showDashboard ? createFromDashboard : undefined;
    // A native artifact in front owns its pixels: the native header gives way to
    // the floating one, because iOS 26 fades content under a navigation bar in
    // the app's appearance (a white band over a dark site). The dashboard, chat
    // and pages the browser renders keep the native header. Where the system
    // moves bars to the side (iPhone Duo), the bar sits beside the artifact,
    // not over it, so the native header keeps its items there instead.
    if (hosted && !close && front && artifactHeader === 'floating') {
      onHeaderHidden?.(true);
      header.setOptions({ headerShown: false });
      // The buttons need the live directory (see PreparedSiteScreen).
      if (!signedIn) { floatingHeader.hide(canvasId); return; }
      floatingHeader.show(canvasId, { menu, chat: () => openChat(front.canvasId, viewTitle) });
      return () => floatingHeader.hide(canvasId);
    }
    floatingHeader.hide(canvasId);
    onHeaderHidden?.(false);
    header.setOptions({
      headerShown: true,
      headerTitle: settingsPage ? viewTitle : '',
      headerLeft: signedIn ? () => <HeaderButton kind="menu" label={menuLabel} onPress={menu} /> : undefined,
      headerRight: close ? () => <HeaderButton kind="close" label={closeLabel} onPress={close} /> : create ? () => <HeaderButton kind="create" label="Create a canvas" onPress={create} /> : chat ? () => <HeaderButton kind="chat" label="Open conversation" onPress={chat} /> : undefined,
      unstable_headerLeftItems: () => signedIn ? [{ type: 'button', label: menuLabel, icon: { type: 'sfSymbol', name: 'sidebar.left' }, onPress: menu }] : [],
      unstable_headerRightItems: () => close ? [{ type: 'button', label: closeLabel, icon: { type: 'sfSymbol', name: 'xmark' }, onPress: close }] : create ? [{ type: 'button', label: 'Create a canvas', icon: { type: 'sfSymbol', name: 'plus' }, onPress: create }] : chat ? [{ type: 'button', label: 'Open conversation', icon: { type: 'sfSymbol', name: 'bubble.left' }, onPress: chat }] : [],
    });
  }, [signedIn, focused, navigation, view, viewCanvas, viewTitle, home, chatReturn, closeConversation, openChat, showDashboard, createFromDashboard, hosted, frontArtifact, floatingHeader, canvasId, sendHome, dock, header, artifactHeader, onHeaderHidden]);
  // The status bar reads over the artifact in front, as the floating header does.
  const statusOwner = `screen:${canvasId}`;
  const frontBackground = frontArtifact ? pageBackgrounds[frontArtifact.canvasId] : undefined;
  useEffect(() => {
    if (focused && hosted && !(home && chatReturn) && frontBackground) claimStatusBar(statusOwner, frontBackground);
    else releaseStatusBar(statusOwner);
  }, [focused, hosted, home, chatReturn, frontBackground, statusOwner, claimStatusBar, releaseStatusBar]);
  useEffect(() => () => releaseStatusBar(statusOwner), [statusOwner, releaseStatusBar]);
  // Native safe areas follow the system rail (including its side in Split View).
  // Content extends behind the transparent header; the initial inset scrolls away.
  return <SafeAreaView edges={{ left: true, right: true, bottom: true }} style={{ backgroundColor: colors.background }}>
    <KeyboardAvoidingView enabled={keyboardVisible} style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View collapsable={false} style={styles.fill} accessibilityElementsHidden={hosted || showDashboard || !focused} importantForAccessibility={hosted || showDashboard || !focused ? 'no-hide-descendants' : 'auto'}>
        <CanvasWebView ref={web} url={url} appUrl={APP_URL} background={colors.background} topInset={headerHeight + 12 + pickerHeight} onEvent={receive}
          focused={focused && !hosted} recoveryId={`web:${canvasId}`}
          onTerminated={() => setAnswering(false)}
          onLoading={() => {
            // Loading Home must not close other tabs and discard their drafts.
            // Authentication snapshots and signed-out events own the directory.
            if (home) { prepared.reset(); setChatReturn(null); }
            // A native artifact in front outlives its page's reload (a crash
            // recovery, a stale build): keep it there, not the dashboard.
            if (frontArtifact) setOptimistic(frontArtifact.canvasId);
            setReady(false); setAnswering(false); setContentReady(false); setFailed(false); setSnapshot(null); setSidebar(false); setPageScreen(false);
          }} onError={() => {
            // A tap waiting on this page will not be answered: drop it, so the
            // failure and its retry show instead of an endless spinner.
            if (home) prepared.fail();
            queued.current = []; setOpening(null); setOptimistic(null); setAnswering(false); setFailed(true);
          }} />
      </View>
      {Object.values(artifacts).map((access) => {
        const visible = shownArtifact(access);
        return <View key={access.canvasId} collapsable={false} accessibilityElementsHidden={!visible || !focused} importantForAccessibility={visible && focused ? 'auto' : 'no-hide-descendants'} pointerEvents={visible ? 'auto' : 'none'} style={[StyleSheet.absoluteFill, { top: snapshot?.artifactPicker ? headerHeight + 60 : pickerArtifacts ? headerHeight + pickerHeight : 0, bottom: -artifactReach, opacity: visible ? 1 : 0 }]}>
          <ArtifactView key={access.version} appUrl={APP_URL} topInset={snapshot?.artifactPicker || pickerArtifacts ? 0 : headerHeight + 12} bottomInset={artifactReach} access={access} background={colors.background} focused={focused && visible}
            onPresented={() => rememberSite(access)}
            onBackground={(color) => setPageBackgrounds((known) => known[access.canvasId] === color ? known : { ...known, [access.canvasId]: color })}
            onRetry={() => {
              // The page may be waiting behind this artifact's own recovery:
              // wake it, and hold the renewal until it answers.
              renewing.current.add(access.canvasId);
              recovery.wake(`web:${canvasId}`);
              sendHome({ type: 'reopen-artifact', canvasId: access.canvasId, resourceId: access.resourceId });
            }} />
        </View>;
      })}
      {pickerArtifacts && !showDashboard && snapshot?.artifactId && <ArtifactPicker artifacts={pickerArtifacts} selected={snapshot.artifactId} onSelect={choosePickerArtifact} top={headerHeight} />}
      {showDashboard && <View style={StyleSheet.absoluteFill}>
        {/* The page reports a directory it could not load (a socket refusal or an
            update it needs) as directoryError; the dashboard covers the page's
            own recovery, so it offers that retry itself. */}
        <Dashboard canvases={shownDirectory?.canvases ?? []} sharedElsewhere={shownDirectory?.sharedElsewhere ?? []} loading={!shownDirectory} failed={failed || Boolean(snapshot?.directoryError)} topInset={headerHeight + 12} bottomInset={0}
          open={openFromDashboard} openElsewhere={openElsewhereFromDashboard} create={createFromDashboard} marketplace={marketplaceFromDashboard} retry={() => { if (failed) { setFailed(false); web.current?.reload(); } else sendHome({ type: 'refresh' }); }} />
      </View>}
      {!showDashboard && !optimistic && (opening !== null || !contentReady || failed) && <Loading failed={failed && opening === null} retry={() => { setFailed(false); web.current?.reload(); }} />}
    </KeyboardAvoidingView>
    {sidebarContent && !dock.docked && <Sidebar visible={sidebar} {...sidebarContent} close={() => setSidebar(false)} ref={edgePull.ref} pull={edgePull.pull} />}
  </SafeAreaView>;
}

export function PinnedCanvasRoute(props: TabScreenProps & { canvasId?: string }) {
  const { prepared } = useSession();
  const canvas = prepared.canvases[props.canvasId ?? props.route.name];
  // Late descriptors may replace the bootstrap spinner, but never a browser
  // artifact or conversation the person has already started using.
  const [browserShown, setBrowserShown] = useState(false);
  const keepBrowser = useCallback(() => setBrowserShown(true), []);
  const handedOff = useContext(PinStageContext).browserPins[props.canvasId ?? props.route.name];
  return !browserShown && !handedOff && canvas ? <PreparedSiteScreen {...props} canvas={canvas} />
    : <CanvasScreen {...props} artifactId={handedOff} onContentReady={keepBrowser} />;
}

/** A hosted pin uses Home's existing API/socket session and opens its actual URL.
 * Other artifact types retain the shared browser renderer. */
function PreparedSiteScreen({ canvas, navigation, header }: TabScreenProps & { canvas: PreparedCanvas }) {
  const { directory, controls, receiveCrashEvent, directoryOwner, present, signIn } = useSession();
  const { colors } = useTheme();
  const { openChat } = useChatNavigation(navigation, header, canvas.canvasId);
  const focused = useIsFocused();
  useLayoutEffect(() => { if (focused) directoryOwner.current = 'Home'; }, [focused, directoryOwner]);
  const network = useNetworkState();
  const keyboardVisible = useKeyboardVisible();
  const artifactHeader = useArtifactHeader();
  const dock = useSidebarDock();
  const [sidebar, setSidebar] = useState(false);
  // The artifact lives in the PinStage layer, loaded since launch; this screen
  // is only the frame it is shown in. Report where that frame is, and whether
  // this tab is the one in front.
  const stage = useContext(PinStageContext);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const measure = useCallback(() => frame.current?.measureInWindow((x, y, width, height) => {
    if (width > 0 && height > 0) stage.frame(canvas.canvasId, { x, y, width, height });
  }), [stage.frame, canvas.canvasId]);
  const shown = useTabShown(focused);
  useEffect(() => { stage.front(canvas.canvasId, shown); if (shown) measure(); }, [stage.front, canvas.canvasId, shown, measure]);
  useEffect(() => () => stage.front(canvas.canvasId, false), [stage.front, canvas.canvasId]);
  const root = useNavigationContainerRef();
  const send = useCallback((command: MobileCommand) => {
    if (command.type === 'open') { present.current?.({ canvasId: command.id, artifactId: command.artifactId }); return; }
    if (command.type === 'sign-out' || command.type === 'switch-workspace') receiveCrashEvent({ type: 'signed-out' });
    if (['home', 'create', 'sign-out', 'switch-workspace'].includes(command.type)) { returnTabsToCanvas(root); navigation.navigate(HOME_ROUTE); }
    controls.current.get('Home')?.send(command);
  }, [present, navigation, receiveCrashEvent, controls, root]);
  const previousConnection = useRef(network.isConnected);
  useEffect(() => {
    // Home already keeps its socket live. A tab tap must not invalidate every
    // prepared Canvas alongside the access request.
    const reconnected = previousConnection.current === false && network.isConnected;
    previousConnection.current = network.isConnected;
    if (focused && reconnected) controls.current.get('Home')?.send({ type: 'refresh' });
  }, [focused, network.isConnected, controls]);
  // A pinned site is always an artifact: the native header gives way to the
  // floating one, so iOS draws no fade over the site's own pixels.
  const floatingHeader = useContext(FloatingHeaderContext);
  const openSidebar = useCallback(() => setSidebar(true), []);
  const edgePull = useSidebarEdge(canvas.canvasId, focused && Boolean(directory), openSidebar);
  useEffect(() => { if (dock.docked) setSidebar(false); }, [dock.docked]);
  const sidebarContent = useMemo(() => directory ? {
    snapshot: { ...directory, canvasId: canvas.canvasId, tabId: canvas.canvasId, view: 'artifact' as const, artifactId: canvas.resourceId, title: canvas.title, artifactPicker: false },
    send, openSettings: () => header.navigate('settings'), signIn: () => { void signIn(controls.current.get('Home') ?? null); },
  } : null, [directory, canvas.canvasId, canvas.resourceId, canvas.title, send, header, signIn, controls]);
  useDockedSidebarContent(canvas.canvasId, focused, sidebarContent);
  useEffect(() => {
    if (!focused) return;
    // Both buttons need the live directory: the sidebar mounts with it and the
    // chat opens through it. A saved copy alone shows the site without them.
    const menu = dock.docked ? dock.toggle : () => setSidebar(true);
    const menuLabel = !dock.docked ? 'Open sidebar' : dock.shown ? 'Hide sidebar' : 'Show sidebar';
    const chat = () => openChat(canvas.canvasId, canvas.title);
    // Where the native bar does not cover the site (iPhone Duo's rail, iPad's
    // top), it holds both buttons, as on the canvas screen.
    if (artifactHeader !== 'floating') {
      floatingHeader.hide(canvas.canvasId);
      header.setOptions({
        headerShown: true, headerTitle: '', headerLeft: undefined, headerRight: undefined,
        unstable_headerLeftItems: () => directory ? [{ type: 'button', label: menuLabel, icon: { type: 'sfSymbol', name: 'sidebar.left' }, onPress: menu }] : [],
        unstable_headerRightItems: () => directory ? [{ type: 'button', label: 'Open conversation', icon: { type: 'sfSymbol', name: 'bubble.left' }, onPress: chat }] : [],
      });
      return;
    }
    header.setOptions({ headerShown: false });
    if (!directory) { floatingHeader.hide(canvas.canvasId); return; }
    floatingHeader.show(canvas.canvasId, { menu, chat });
    return () => floatingHeader.hide(canvas.canvasId);
  }, [focused, canvas.canvasId, canvas.title, navigation, header, openChat, floatingHeader, directory, dock, artifactHeader]);
  return <SafeAreaView edges={{ top: artifactHeader === 'top', left: true, right: true, bottom: true }} style={{ backgroundColor: colors.background }}>
    <KeyboardAvoidingView enabled={keyboardVisible} style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View ref={frame} collapsable={false} style={styles.fill} onLayout={measure} />
    </KeyboardAvoidingView>
    {sidebarContent && !dock.docked && <Sidebar visible={sidebar} {...sidebarContent} close={() => setSidebar(false)} ref={edgePull.ref} pull={edgePull.pull} />}
  </SafeAreaView>;
}

/** The conversation sheet (`app/(main)/conversation.tsx`), for organizations without inline chat. */
export function Conversation({ params, navigation }: { params: { id: string; workspacePath: string; title: string }; navigation: NavigationProp<ParamListBase> }) {
  const { colors } = useTheme();
  const { controls, signOut, present } = useSession();
  const web = useRef<CanvasWebViewHandle>(null);
  const [loading, setLoading] = useState(true);
  const keyboardVisible = useKeyboardVisible();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const close = () => navigation.goBack();
    navigation.setOptions({
      headerRight: Platform.OS === 'ios' ? () => <HeaderButton kind="close" label="Close conversation" onPress={close} /> : undefined,
      unstable_headerRightItems: () => [{ type: 'button', label: 'Close conversation', icon: { type: 'sfSymbol', name: 'xmark' }, onPress: close }],
    });
  }, [controls, navigation]);
  return <SafeAreaView edges={{ left: true, right: true, bottom: true }} style={{ backgroundColor: colors.background }}>
    <KeyboardAvoidingView enabled={keyboardVisible} style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View collapsable={false} style={styles.fill}>
        <CanvasWebView ref={web} url={mobileUrl(APP_URL, params.workspacePath, params.id)} appUrl={APP_URL} background={colors.background}
          onLoading={() => { setLoading(true); setFailed(false); }} onError={() => { setLoading(false); setFailed(true); }}
          onEvent={(event) => { if (mobileContentReady(event)) setLoading(false); if (event.type === 'signed-out') { navigation.goBack(); signOut(); } if (event.type === 'open-canvas') { navigation.goBack(); present.current?.({ canvasId: event.id, artifactId: event.artifactId }); } }} />
      </View>
      {(loading || failed) && <Loading failed={failed} retry={() => web.current?.reload()} />}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
function Loading({ failed, retry }: { failed: boolean; retry: () => void }) {
  const { colors } = useTheme();
  return <View style={[StyleSheet.absoluteFill, styles.loading, { backgroundColor: colors.background }]}>
    {failed ? <><Text style={{ color: colors.text }}>Rally couldn’t load. Check your connection.</Text><Pressable accessibilityRole="button" onPress={retry} style={{ padding: 20 }}><Text style={{ color: colors.text }}>Try again</Text></Pressable><Pressable accessibilityRole="button" onPress={() => { void shareDiagnostics().catch(() => undefined); }} style={{ padding: 16 }}><Text style={{ color: colors.text }}>Share diagnostics</Text></Pressable></> : <ActivityIndicator accessibilityLabel="Opening Rally" color={colors.accent} />}
  </View>;
}
const styles = StyleSheet.create({ fill: { flex: 1 }, passThrough: { pointerEvents: 'box-none' }, loading: { alignItems: 'center', justifyContent: 'center', padding: 24 } });
