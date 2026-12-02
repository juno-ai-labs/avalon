import type { ComponentType } from 'react';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';
import { requireNativeView, requireOptionalNativeModule } from 'expo';

export type HorizontalSizeClass = 'compact' | 'regular';
export type SizeClassChangeEvent = NativeSyntheticEvent<{ horizontal: HorizontalSizeClass }>;
export type RallySizeClassViewProps = ViewProps & { onSizeClassChange: (event: SizeClassChangeEvent) => void };

/** The native view, or null in a binary built before the module existed. */
export const RallySizeClassView: ComponentType<RallySizeClassViewProps> | null =
  requireOptionalNativeModule('RallySizeClass') ? requireNativeView<RallySizeClassViewProps>('RallySizeClass') : null;
