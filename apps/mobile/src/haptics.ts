import * as Haptics from 'expo-haptics';
import type { MobileEvent } from './protocol';

type HapticKind = Extract<MobileEvent, { type: 'haptic' }>['kind'];

/**
 * Plays a haptic named by a page or by the shell's own native controls. The
 * caller decides when; this decides how it feels, on the platform's own
 * generators. A device without a haptic engine, or with system haptics off,
 * makes these calls do nothing, and a failure is not worth a diagnostic: the
 * tap it accompanies already happened.
 */
export function playHaptic(kind: HapticKind): void {
  const played = kind === 'light' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    : kind === 'medium' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
      : Haptics.notificationAsync(kind === 'success' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error);
  void played.catch(() => undefined);
}
