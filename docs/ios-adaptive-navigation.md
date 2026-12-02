# Navigation on iPhone, iPhone Duo and iPad

How to build an iOS app's navigation so it works on a standard iPhone, on
iPhone Duo in every pose, and on iPad at every window size. It sets out the
platform model, the rules that follow from it, which Expo Router piece to use
for what, and how Rally's mobile app (`apps/mobile`) applies them. The app's own
mechanics (the canvas stage, the sidebar, pins) are owned by
[`mobile-canvas-client.md`](mobile-canvas-client.md); this document is the
platform guide that one builds on. Read it before changing a layout, a
navigator, a header or tab bar, or anything drawn above the routes.

Sources, read in December 2026 against Expo SDK 58 and iOS 27.1, are listed at
the end. Where this guide says "Apple says" or "Expo says", the claim is from
those pages. Where it describes Rally's behaviour, it is from the code.

## The model: size classes, not devices

Apple's one instruction for iPhone Duo is to keep designing for iPhone. A
layout picks its shape from the **horizontal size class** of the space it is
given, not from the device, its orientation or the hinge:

- **Compact width**: one column. Every iPhone in portrait, iPhone Duo's outer
  display, either window of Split View on Duo's inner display, and a narrow
  iPad window (Split View, Slide Over, a small Stage Manager window).
- **Regular width**: room for a sidebar beside content. iPhone Duo's inner
  display used whole, and a full or wide iPad window.

The same app moves between these at run time. Duo folds and unfolds, the
person drags a Split View divider, an iPad window resizes, and on iOS 27 an
iPhone app is resizable (iPhone Mirroring, running on iPad). So:

- Let a layout widen rather than switch designs, and keep the same features and
  state at every size (Apple's Mail: a list or one message when closed, both
  side by side when open).
- Base layout on the window or the containing view's bounds, read at render
  time. Never cache a width: a value read when a toast appeared is stale after a
  fold. In Split View on Duo the left window is 469pt wide (Expo's guide).
- Never decide layout from `Platform.isPad`, the orientation, or the hinge.
  Apple and Expo both say hinge state is for interactions and effects (a
  tabletop camera shutter, parallax), not layout. Apple's UIKit guidance names
  `UIDevice.userInterfaceIdiom` and `UIInterfaceOrientation` as the wrong
  inputs.
- Orientation locks are only preferences on iOS 27: `ScreenOrientation.lockAsync`
  can be refused and `ios.requireFullScreen` no longer opts out of resizing.

### Where iOS puts the bars

On iPhone Duo the system moves the navigation bar, toolbar, tab bar, status bar
and Dynamic Island into a **vertical rail** on one side, to save height:

| Situation | Bars |
| --- | --- |
| Standard iPhone | Horizontal, top and bottom, as before. |
| Duo closed (outer display) | Rail on the side, aligned with the outer camera. |
| Duo open, landscape or book pose | Rail on the side, so controls stay in the same place as on the closed display. |
| Duo open, portrait | Horizontal bars. The rail is off: there is room. |
| Duo open, Split View | Each window puts its bars on its **outer** edge. The left window's rail is on the left. |
| iPad | Horizontal. `NativeTabs` sits at the top centre, not the bottom. |

The rail stays on the camera's physical edge in right-to-left languages, so
read both the left and the right inset. A Live Activity in the Dynamic Island
takes rail space too, and iOS then folds toolbar items into an overflow menu.

Inside a split view showing several columns, the sidebar's and content
column's bars are horizontal and only the detail column's go vertical
(Apple's "Preparing your app for iPhone Duo").

## Rules

### 1. Let iOS draw navigation

Use the system navigators: Expo Router's `Stack` and `NativeTabs`, and the
split view. iOS then places, moves, animates and overflows their bars in every
pose, which no JavaScript header or tab bar does. Expo's guide says custom JS
headers and `<TabList>` get only "minimal compatibility": they stay inside the
safe area with horizontal bars, leave a large empty top inset on an open Duo in
portrait, and `<TabList>` in the rail is deliberately unsupported. Apple asks
apps not to override the default bar placement.

Put header actions on the navigator as native items so the system can move them
into the rail or the overflow menu: `Stack.Toolbar` items, or React
Navigation's `unstable_headerLeftItems` / `unstable_headerRightItems` with SF
Symbols. A custom `headerLeft` / `headerRight` view is a custom view, and a
custom view never goes into the rail.

### 2. Choose the top-level shape by what the app navigates

Apple's order of preference on iPhone and iPad:

1. **A tab bar first.** It leaves the most room for content and keeps each
   section's navigation state. Five or fewer tabs, so the compact and regular
   bars match. Never hide or disable a tab because its content is missing;
   explain the empty state.
2. **A tab bar that adapts to a sidebar**, when there are more destinations
   than a tab bar holds. In Expo Router this is `NativeTabs` with
   `sidebarAdaptable` (iOS 18+) or `preferredPlacement` (`'automatic'`,
   `'sidebar'`, `'tabBar'`; iOS 27+, built with Xcode 27). Setting
   `preferredPlacement` also turns `sidebarAdaptable` on. The sidebar shows on
   iPad and, on iOS 27, on larger iPhones (including Duo open) in landscape;
   elsewhere the same tabs are a bar.
3. **A sidebar only**, when the sidebar is the app's navigation (folders,
   collections, a user-ordered list): a split view with the sidebar in its
   primary column. On a compact width it collapses to one column (rule 3).

Keep the hierarchy to two levels in a sidebar; deeper data gets a three-column
split view. Don't combine a sidebar-adaptable tab bar with a separate split
view sidebar: iPad then offers two sidebars side by side.

### 3. A split view collapses, and its sidebar is then behind Back

Expo Router's `SplitView` (`expo-router/unstable-split-view`) wraps
`UISplitViewController` through react-native-screens' `Split.Host`. What
matters when building on it:

- **Regular width shows columns side by side; compact width collapses them to
  one**, shown one at a time. UIKit decides, from the window's horizontal size
  class, and reports it with `onCollapse` / `onExpand`. On Duo open in book
  pose the columns settle either side of the fold. Those events fire only while
  the split is mounted, so they can't decide whether to mount one. No
  JavaScript API gives the size class; a native view that reads its
  `traitCollection` does (Rally's `modules/rally-size-class`).
- **Decide what a compact window shows.** Either keep the split mounted and let
  it collapse, with the system back button leading to the sidebar (the rest of
  this rule), or mount it only in a regular window and give a compact one its
  own navigation, such as a drawer. Choose by the size class, never by device
  or hinge, or a compact window (Duo Split View, a narrow iPad window) gets a
  collapsed split the app did not plan for.
- **Collapsed, the system back button is the only way back to the sidebar.**
  It also sits where the app's own leading header button would be, and can
  cover it.
  `topColumnForCollapsing` chooses the column in front after a collapse
  (`'secondary'` for the content). A sidebar choice must bring the content back
  itself with the host's `show('secondary')` (a `SplitHostCommands` ref,
  react-native-screens 4.24+). Expo lists "go back with the system back
  button" as a known limitation: there is no programmatic back and no event in
  Expo Router's wrapper that says which column is in front.
- **Know which column is on screen from the column, not from navigation.**
  React Navigation's focus does not change when Back slides the sidebar in
  over a collapsed split: the routes in the content column stay focused while
  off screen. `Split.Column` (react-native-screens) emits `onWillAppear`,
  `onDidAppear`, `onWillDisappear` and `onDidDisappear` from its view
  controller, including for a pop, a push and a cancelled back swipe. Expo
  Router's `SplitView.Column` drops those props, so an app that needs them
  renders `Split.Host` and `Split.Column` from `react-native-screens/experimental`
  directly. That is the same component the wrapper renders, not a patch; copy
  the wrapper's per-column `SafeAreaView` plus `SafeAreaProvider` so each column
  reports its own insets.
- **Limits** (Expo, SDK 58): alpha; one split view, at the root layout only (or
  inside a `Slot`), never nested or inside another navigator; at most two
  `SplitView.Column`s before the content, plus an iOS 26+ `Inspector`; the
  column's navigation bar can't be customised yet; iOS only (elsewhere it is a
  `Slot`).
- `horizontalSafeAreaInsets` (`'expanded'` default, `'always'`, `'never'`)
  says whether the split insets each column sideways. If the screens inset
  themselves, use `'never'`, or the rail's gap doubles.
- Apple: split views adjust column width and margins around the fold on their
  own, and a split view belongs in a regular, not a compact, environment.
  "Account for narrow, compact, and intermediate window widths" on iPad, and
  make it possible to move between the panes in a logical way at each.

### 4. Nothing drawn above the navigators may ignore them

The navigators own what is on screen. A view placed in a layer above them (an
overlay, a floating button, Rally's canvas stage) is outside their transitions
and their visibility, so it must follow both by hand:

- Show it only while its route is shown **and** its column is on screen
  (rule 3). Focus alone misses a collapsed split's back. Mounting the split
  only in a regular window, where it never collapses, removes this case.
- Measure the frame it covers again once a transition **ends**
  (`onDidAppear`, the tab's focus), not during it. A frame measured mid-slide is
  offset by however far the slide had got.
- Hide it under a pushed screen and under a sheet the system presents above
  the window, by the same reasoning.
- Prefer not to need this. Rally has the layer because `NativeTabs` remounts
  every tab when the visible set changes and a root layout swap remounts the
  routes (rule 7), and reloading its Home page costs about 30 seconds. Neither
  remount can be turned off without patching a library.

### 5. Organise bar items for the rail

From Apple's HIG and "Preparing your app for iPhone Duo":

- The rail is one column. Top: primary navigation (Back or Close). Next:
  prominent actions (Done, Compose). Then the rest, in their groups. iOS adds
  Back itself inside a navigation controller.
- Give every non-text item **both an icon and a title**. The rail uses the
  icon, a horizontal bar prefers the icon, the overflow menu uses both. An item
  with only a title, or with a custom view, is never shown in the rail.
- Group related items (`UIBarButtonItemGroup`) instead of spacing them by hand.
- Overflow runs bottom to top. Set visibility priority for whole groups first,
  then items. Keep badged items visible longer. Use the system overflow menu,
  and keep the ellipsis symbol for it.
- `Stack.Toolbar.Button` and `Stack.Toolbar.Menu` take `axisBehavior`
  (`'automatic'`, `'horizontalOnly'`, `'verticalPreferred'`; iOS 27.1 SDK).
  Expo says it is not in a published expo-router release yet: header items stay
  `'automatic'` until react-native-screens reads it.
- `useVerticalBarEdgeIOS()` (`expo-status-bar`) returns `'leading'`,
  `'trailing'` or `null`: whether this screen has a rail now. It is not a Duo
  test (Duo open in portrait returns `null`). `<StatusBar
  verticalBarBehaviorIOS="disabled" />` turns the rail off for one screen; keep
  it for screens better served by horizontal bars (a video player, a
  calculator), and keep the choice stable per screen.
- Keep controls where they are across poses, so people don't relearn them.

### 6. Safe areas carry the rail

- The rail takes an **84pt** inset on the left or right. Use
  `react-native-safe-area-context` (`SafeAreaView` or `useSafeAreaInsets`), and
  audit every screen for the horizontal insets.
- Pad the **content**, not the screen root or the scroll view: backgrounds and
  hero images may run under the rail (Apple calls this a background extension)
  as long as nothing interactive sits there. Inside a `ScrollView`, wrap the
  content in `<SafeAreaView edges={['left', 'right']}>` so the background
  scrolls edge to edge. Full-bleed carousels need their own end padding.
  (`contentInsetAdjustmentBehavior="automatic"` will cover this once React
  Native PR #59194 ships.)
- Absolutely positioned views add the inset: `right: insets.right + 16`, not
  `right: 16`.
- In a `NativeTabs` screen, `insets.bottom` includes the tab bar only when the
  bar runs along the bottom. Never add a fixed tab bar height; Expo can't
  measure it.
- A view in a `Modal` or in another column reads the insets of its own window or
  column: give it its own `SafeAreaProvider`. Expo's split view wraps each
  column in one.
- `SafeAreaView` is native and updates without a bridge delay on rotation;
  prefer it to the hook.
- On web, Expo Router (SDK 58) no longer feeds insets through the library; use
  CSS `env(safe-area-inset-*)`.

### 7. Keep state through every fold and resize

Folding Duo or resizing a window must keep the scroll position, the open item,
drafts and pending work. Watch for the remounts that lose them:

- `NativeTabs` remounts the whole navigator when the set of visible tabs
  changes (a `hidden` trigger flips, a `role` changes to or from `search`).
  Expo says to change tab visibility only before mount or while the navigator
  is off screen.
- Swapping the root layout (a split view on one size, plain routes on another)
  remounts everything below it.
- Keep long-lived state above the navigators, or in an external store.

### 8. The fold: let containers handle it

- The system moves alerts, menus, popovers and sheets off the fold, and split
  views adjust their columns.
- For two-pane **content** (not navigation), use Expo UI's `ArrangementView`
  (SwiftUI's, iOS 27.1+; below that its children render with no container):
  `arrangementViewStyle('split')` places a primary and a secondary view side by
  side when wider than tall and stacked when taller, around the fold;
  `'overlay'` layers them and moves them to each side when partly folded.
  `splitArrangementLayoutSize` bounds one pane; `overlayArrangementEdge`
  chooses the edge.
- **Keep navigation outside arrangement views.** Put the split view and tabs
  around them, and don't put an arrangement view inside a split view column,
  list or scroll view that could hide part of it.
- Grids: an even number of columns, so the fold falls between them.
- Custom UI that must avoid the fold or a camera (a game) reads reserved
  regions: `react-native-reserved-regions` reports `division` and `occlusion`
  frames relative to its provider. Expo marks hand-splitting a layout around
  the fold with it as the wrong approach; use `ArrangementView`.
- Avoid large layout changes as the device folds: move only what must move to
  stay visible and tappable.

## Choosing per situation

| Window | Size class | Split view | Sidebar reached by | Tab bar |
| --- | --- | --- | --- | --- |
| iPhone, portrait; most iPhones in landscape | Compact | Collapsed | The app's own drawer, or Back if a split view is used | Bottom |
| Large iPhone (Plus, Pro Max), landscape | Regular | Side by side, if the app mounts one | Always shown, or the drawer if the app keeps one | Bottom |
| Duo closed | Compact | Collapsed | Same as iPhone | In the rail |
| Duo open, whole display | Regular | Columns side by side, around the fold | Always shown (or the sidebar toggle) | Rail in landscape and book pose; bottom in portrait |
| Duo open, one window of Split View | Compact | Collapsed | Back, or the app's drawer | Rail on the window's outer edge |
| iPad, full or wide window | Regular | Side by side | Always shown (or the toggle) | Top centre |
| iPad, narrow window | Compact | Collapsed | Back, or the app's drawer | Bottom |

The row that is easy to miss is **Duo open in Split View**: the device is
unfolded, but the app's window is compact.

## How Rally applies this

The product owner's constraints, which every choice below answers to: use
iOS's own pieces rather than rebuilding them; carry no patches to libraries;
never reload Home or a hosted pin (latency is a product goal); and on iPhone
Duo put the toolbar buttons and tab bar in the rail, float nothing over
artifacts, and, wherever the window is compact, show no back button but open
Rally's own drawer from the sidebar button (the closed-Duo reference layout).

`apps/mobile` follows rules 1, 5 and 6 with the system navigators: a `Stack`
holding `NativeTabs` (Home and four declared pin slots), header actions as
native items with SF Symbols, the sidebar as the primary column of Expo
Router's `SplitView` in a regular-width window, and screens that inset
themselves (`horizontalSafeAreaInsets="never"`; with the split's insets as well
the rail's gap doubled). It sets no `preferredPlacement` on the tabs: on iPad
that turns on the tab bar's own sidebar beside the split view's column, and
the system sidebar can hold only tabs, not the canvas list, pin editing or the
account row (rule 2). iOS still moves the tab bar into the Duo's rail without
it. Home's page and the hosted pins draw in a canvas stage above the routes so
pin changes and folds don't reload them (rules 4 and 7);
[`mobile-canvas-client.md`](mobile-canvas-client.md) owns the details.

For a compact window Rally takes rule 3's second shape. The split view is
chosen by the window's **horizontal size class**, which a local module reports
from a view at the app's root (`modules/rally-size-class`,
`src/split-device.tsx`). A regular window on iPad or Duo (an iPad window
used whole, Duo open and used whole) gets the split view, always expanded. A
compact one (Duo closed, either window of Split View on Duo or iPad, Slide
Over, a narrow Stage Manager window) gets plain routes and the drawer, and so
does every other iPhone at every size: the product asks for the tab bar and
drawer there, and in a large iPhone's regular-width landscape the split view
floated its column over the header's sidebar button and cut the content
short. A split is therefore never collapsed while mounted, the sidebar is
never behind the system back button, and the stage only has to follow its
routes. A change of size class remounts the routes below the root once; Home
and the hosted pins survive it in the stage.

The size class decides this, not the device, because deciding by device and
hinge caused a bug: on an open Duo in Split View the hinge said "open", Rally
mounted a split, UIKit collapsed it, and Back left the stage drawing the page
over the sidebar.

Known gaps against this guide, so a change in this area knows what it is up
against:

- **The sidebar column's bar is empty** (82pt on an open Duo): Expo's split
  view can't set a column header yet, so "Rally" sits in the column's content.
  It belongs in that bar as its title once an API exists.
- **The stage exists to work around remounts** (rule 4). Every view in it has
  to follow its route and re-measure after transitions. A pin the browser
  renders still lives in its tab and reloads on a pin change, and Home no
  longer scrolls under the header and tab bar on iPhone and iPad.
- **Where the artifact's buttons go still reads `Platform.isPad`**
  (`useArtifactHeader`): it mirrors where iPad draws its tab bar, not a layout
  choice.
- **The iPad sidebar column is empty before an organisation is chosen**:
  hiding it then would make it flap during organisation switches.

## Testing

Use the iPhone Duo simulator in Xcode 27.1's Device Hub (open, fold to any
angle, rotate) and an iPad simulator. Remotely, start an EAS simulator with
`--type agent-device` and drive it with `agent-device`: `fold open|half-open|closed`,
and on an open Duo `gesture swipe split-view-left|split-view-right` to put the
app in one window of Split View, `open <bundle id>` for the app on the other
side, and `gesture swipe split-view-exit` to leave. EAS's plain
`simulator:control` actions can't reach Split View, and neither tool can make
a narrow iPad window. Check each:

- **Standard iPhone**: nothing changed.
- **Duo closed**: nothing important under the rail; every control responds;
  the expected header items in the rail, the rest in overflow.
- **Duo open**: the same design, wider; nothing under the rail; bars return to
  top and bottom in portrait.
- **Duo partly open**: nothing to read or tap in the fold; sheets and popovers
  on one side.
- **Duo open, Split View on either side**: content clear of the rail, which is
  on the left edge of the left window; with a split view, collapsed: Back to
  the sidebar, choose a destination, and return.
- **Folding with a screen open**: same scroll position, state and actions.
- **iPad**: full window, then narrow it through Split View and Slide Over, and
  widen it again.

StandBy and most app extensions don't run in the Duo simulator; check widgets
on a device.

## Sources

- Expo, [Supporting iPhone Duo with Expo](https://expo.dev/blog/supporting-iphone-duo)
- Expo, [SDK 58 changelog](https://expo.dev/changelog/sdk-58)
- Expo Router [native tabs reference](https://docs.expo.dev/versions/v58.0.0/sdk/router/native-tabs/)
  and [guide](https://docs.expo.dev/router/advanced/native-tabs/)
- Expo Router [stack reference](https://docs.expo.dev/versions/v58.0.0/sdk/router/stack/)
  and [stack toolbar guide](https://docs.expo.dev/router/advanced/stack-toolbar/)
- Expo Router [split view](https://docs.expo.dev/versions/v58.0.0/sdk/router/split-view/)
- Expo [safe area context](https://docs.expo.dev/versions/v58.0.0/sdk/safe-area-context/)
  and [safe areas guide](https://docs.expo.dev/develop/user-interface/safe-areas/)
- Expo UI [ArrangementView](https://docs.expo.dev/versions/v58.0.0/sdk/ui/swift-ui/arrangementview/)
  and [modifiers](https://docs.expo.dev/versions/v58.0.0/sdk/ui/swift-ui/modifiers/)
- Expo [hinge](https://docs.expo.dev/versions/v58.0.0/sdk/hinge/) and
  [screen orientation on iOS 27](https://docs.expo.dev/versions/v58.0.0/sdk/screen-orientation/#orientation-locks-on-ios-27-and-later)
- [react-native-reserved-regions](https://github.com/appandflow/react-native-reserved-regions)
- Apple HIG: [Designing for iPhone Duo](https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo),
  [Split views](https://developer.apple.com/design/human-interface-guidelines/split-views),
  [Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars),
  [Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars)
- Apple, [Preparing your app for iPhone Duo](https://developer.apple.com/documentation/technologyoverviews/preparing-your-app-for-iphone-duo)

Apple's pages render with JavaScript; their text is served as JSON under
`https://developer.apple.com/tutorials/data/…` with the same path and `.json`.
