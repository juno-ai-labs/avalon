import type { HorizontalSizeClass } from '../modules/rally-size-class/src/RallySizeClassView';

/** What decides the layout: the kind of device, and on iPhone Duo its hinge. */
export interface LayoutDevice {
  pad: boolean;
  /** `null` on a device without a hinge. */
  hinge: 'closed' | 'open' | null;
}

/** Only iPad and iPhone Duo ever dock the sidebar; other iPhones keep the drawer. */
export function docksSidebar(device: LayoutDevice): boolean {
  return device.pad || device.hinge !== null;
}

/** The guess used until the window first reports its size class. */
export function launchSizeClass(device: LayoutDevice): HorizontalSizeClass {
  return device.pad || device.hinge === 'open' ? 'regular' : 'compact';
}

/** Whether UIKit's split view hosts the app: a docking device in a regular-width window. */
export function usesSplitView(device: LayoutDevice, sizeClass: HorizontalSizeClass): boolean {
  return docksSidebar(device) && sizeClass === 'regular';
}
