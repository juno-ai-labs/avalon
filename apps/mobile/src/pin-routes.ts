/** Keep a canvas in the same native destination until it is unpinned. */
export function allocatePinSlots(previous: readonly (string | null)[], pins: readonly string[], capacity: number): (string | null)[] {
  const slots = Array.from({ length: capacity }, (_, index) => {
    const id = previous[index];
    return id && pins.includes(id) ? id : null;
  });
  const additions = pins.filter((id) => !slots.includes(id));
  return slots.map((id) => id ?? additions.shift() ?? null);
}

/**
 * The slot routes in the order the tab bar shows them: occupied slots by
 * their canvas's place in the pin list, then empty slots in slot order. A
 * slot keeps its canvas when pins move, so the order is the bar's alone.
 */
export function pinSlotOrder<Slot extends string>(slots: readonly Slot[], routeCanvases: Readonly<Record<string, string | null>>, pins: readonly string[]): Slot[] {
  const rank = (slot: Slot) => {
    const id = routeCanvases[slot];
    const place = id ? pins.indexOf(id) : -1;
    return place >= 0 ? place : pins.length + slots.indexOf(slot);
  };
  return [...slots].sort((a, b) => rank(a) - rank(b));
}
