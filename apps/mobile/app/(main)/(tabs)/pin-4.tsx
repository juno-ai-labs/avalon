import { PinSlotRoute, useTabScreenProps } from '../../../App';

/** A pinned canvas's tab; `CanvasTabs` assigns the canvas to this slot. */
export default function PinRoute() {
  return <PinSlotRoute {...useTabScreenProps()} />;
}
