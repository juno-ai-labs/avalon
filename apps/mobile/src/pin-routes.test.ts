import { describe, expect, it } from 'vitest';
import { allocatePinSlots, pinSlotOrder } from './pin-routes';

describe('native pin destinations', () => {
  it('keeps canvas identities in their destinations when display order changes', () => {
    expect(allocatePinSlots(['newsletter', 'grocery', null, null], ['grocery', 'newsletter'], 4))
      .toEqual(['newsletter', 'grocery', null, null]);
  });
  it('releases an unpinned destination without moving the remaining canvas', () => {
    expect(allocatePinSlots(['newsletter', 'grocery', null, null], ['grocery'], 4))
      .toEqual([null, 'grocery', null, null]);
  });
  it('reuses empty destinations and starts fresh for a new account scope', () => {
    expect(allocatePinSlots([null, 'grocery', null, null], ['grocery', 'podcast'], 4))
      .toEqual(['podcast', 'grocery', null, null]);
    expect(allocatePinSlots([], ['podcast'], 4)).toEqual(['podcast', null, null, null]);
  });
});

it('shows occupied slots in the pin order, then the empty ones', () => {
  const slots = ['pin-1', 'pin-2', 'pin-3', 'pin-4'] as const;
  const routes = { 'pin-1': 'newsletter', 'pin-2': null, 'pin-3': 'grocery', 'pin-4': null };
  expect(pinSlotOrder(slots, routes, ['grocery', 'newsletter'])).toEqual(['pin-3', 'pin-1', 'pin-2', 'pin-4']);
  expect(pinSlotOrder(slots, routes, ['newsletter', 'grocery'])).toEqual(['pin-1', 'pin-3', 'pin-2', 'pin-4']);
});
