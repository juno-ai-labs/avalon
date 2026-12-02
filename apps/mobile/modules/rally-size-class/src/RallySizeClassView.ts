import type { ComponentType } from 'react';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';
import { requireNativeView, requireOptionalNativeModule } from 'expo';

export type HorizontalSizeClass = 'compact' | 'regular';
export type SizeClassChangeEvent = NativeSyntheticEvent<{ horizontal: HorizontalSizeClass }>;
export type RallySizeClassViewProps = ViewProps & { onSizeClassChange: (event: SizeClassChangeEvent) => void };

/** The native view; null on Android and in a dev client built before the module. */
export const RallySizeClassView: ComponentType<RallySizeClassViewProps> | null =
  requireOptionalNativeModule('RallySizeClass') ? requireNativeView<RallySizeClassViewProps>('RallySizeClass') : null;
