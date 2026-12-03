import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { useTheme } from '../../src/theme';

export const unstable_settings = { anchor: '(tabs)' };

/** The content column's stack: the canvas tabs, Settings over them, and the
 * conversation sheet for organizations without inline chat. The tabs carry
 * no header here; each tab's own stack draws it. */
export default function MainLayout() {
  const { colors } = useTheme();
  return <Stack>
    {/* Each tab has its own stack and header (`TabStack`), inside the tab bar
        controller, as UIKit expects; on iPhone Duo the rail then lays out
        the header's buttons and the tab bar together. */}
    <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
    <Stack.Screen name="settings" options={{ title: 'Settings', headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerShadowVisible: false, headerTintColor: colors.text }} />
    <Stack.Screen name="diagnostics" options={{ title: 'Diagnostics', headerShadowVisible: false, headerStyle: { backgroundColor: colors.background }, headerTintColor: colors.text, headerBackTitle: 'Settings' }} />
    <Stack.Screen name="conversation" options={{ presentation: Platform.OS === 'ios' ? 'formSheet' : 'card', title: 'Conversation', sheetGrabberVisible: true }} />
  </Stack>;
}
