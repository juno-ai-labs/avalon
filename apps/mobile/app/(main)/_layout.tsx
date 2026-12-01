import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { useTheme } from '../../src/theme';

export const unstable_settings = { initialRouteName: '(tabs)' };

/** The content column's stack: the canvas tabs, Settings over them, and the
 * conversation sheet for organizations without inline chat. */
export default function MainLayout() {
  const { colors } = useTheme();
  return <Stack>
    <Stack.Screen name="(tabs)" options={{ headerTitle: '', headerTransparent: true, headerShadowVisible: false, headerTintColor: colors.text }} />
    <Stack.Screen name="settings" options={{ title: 'Settings', headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerShadowVisible: false, headerStyle: { backgroundColor: colors.background }, headerTintColor: colors.text }} />
    <Stack.Screen name="diagnostics" options={{ title: 'Diagnostics', headerShadowVisible: false, headerStyle: { backgroundColor: colors.background }, headerTintColor: colors.text, headerBackTitle: 'Settings' }} />
    <Stack.Screen name="conversation" options={{ presentation: Platform.OS === 'ios' ? 'formSheet' : 'card', title: 'Conversation', sheetGrabberVisible: true }} />
  </Stack>;
}
