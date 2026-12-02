import { Platform } from 'react-native';
import { getHinge } from 'expo-hinge';

/**
 * Whether this device hosts the app in UIKit's split view (Expo Router's
 * SplitView): iPad, and iPhones with a hinge (iPhone Duo), where a regular-width
 * window shows the sidebar beside the content. Other iPhones are always compact,
 * where the split view would only collapse and stack its own navigation bar over
 * Rally's, so they keep the tab bar and drawer.
 *
 * Decided once at launch: a device does not change type, and switching the root
 * layout later would remount every screen and WebView.
 */
export const USES_SPLIT_VIEW = Platform.OS === 'ios' && (Platform.isPad || getHinge() !== null);
