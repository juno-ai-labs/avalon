import { Platform } from 'react-native';
import { getHinge, useHinge } from 'expo-hinge';

/**
 * Whether this device can host the app in UIKit's split view (Expo Router's
 * SplitView): iPad, and iPhones with a hinge (iPhone Duo). Other iPhones are
 * always compact, where the split view would only collapse and stack its own
 * navigation bar over Rally's, so they keep the tab bar and drawer.
 */
export const IPAD = Platform.OS === 'ios' && Platform.isPad;
export const SPLIT_DEVICE = IPAD || (Platform.OS === 'ios' && getHinge() !== null);

/**
 * Whether the split view hosts the app now. On iPhone Duo it does only while
 * open: closed, the outer display is compact, and the split view would collapse
 * to a stack with a system back button to the sidebar. Closed, Rally instead
 * matches the iPhone layout, with its own sidebar behind the sidebar button.
 * Switching remounts the screens below the root once per fold; the session
 * above them stays.
 */
export function useSplitView(): boolean {
  const hinge = useHinge();
  if (!SPLIT_DEVICE) return false;
  if (IPAD) return true;
  return hinge?.status !== 'closed';
}
