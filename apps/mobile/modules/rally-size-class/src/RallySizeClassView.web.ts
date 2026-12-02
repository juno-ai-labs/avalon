import type { ComponentType } from 'react';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';

export type HorizontalSizeClass = 'compact' | 'regular';
export type SizeClassChangeEvent = NativeSyntheticEvent<{ horizontal: HorizontalSizeClass }>;
export type RallySizeClassViewProps = ViewProps & { onSizeClassChange: (event: SizeClassChangeEvent) => void };

export const RallySizeClassView: ComponentType<RallySizeClassViewProps> | null = null;
