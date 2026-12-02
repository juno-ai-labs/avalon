import { expect, it } from 'vitest';
import { canvasCanonicalUrl } from '@rally/contracts/links';
import { notificationPresentation, pinSlotFor } from './present-target';

const app = 'https://app.rallywith.ai';
const workspaceId = '00000000-0000-4000-8000-000000000001';
const canvasId = '00000000-0000-4000-8000-000000000002';
const turnId = '00000000-0000-4000-8000-000000000003';
const artifactId = '00000000-0000-4000-8000-000000000004';
const otherWorkspace = '00000000-0000-4000-8000-000000000009';

it('presents a canvas notification in the Organization in front, at its artifact when it names one', () => {
  expect(notificationPresentation(canvasCanonicalUrl(app, { region: 'global', workspaceId, canvasId }), app, workspaceId)).toEqual({ canvasId });
  expect(notificationPresentation(canvasCanonicalUrl(app, { region: 'global', workspaceId, canvasId, artifactId }), app, workspaceId)).toEqual({ canvasId, artifactId });
});

it('leaves a link to a message, or into another Organization, to Home', () => {
  expect(notificationPresentation(canvasCanonicalUrl(app, { region: 'global', workspaceId, canvasId, turnId, sequence: 3 }), app, workspaceId)).toBeNull();
  expect(notificationPresentation(canvasCanonicalUrl(app, { region: 'global', workspaceId: otherWorkspace, canvasId }), app, workspaceId)).toBeNull();
  expect(notificationPresentation(canvasCanonicalUrl(app, { region: 'global', workspaceId, canvasId }), app, undefined)).toBeNull();
});

it('finds the tab slot that holds a pinned canvas', () => {
  const routes = { index: 'Home', 'pin-1': 'a', 'pin-2': canvasId, 'pin-3': null };
  expect(pinSlotFor(canvasId, routes, ['pin-1', 'pin-2', 'pin-3'])).toBe('pin-2');
  expect(pinSlotFor('unpinned', routes, ['pin-1', 'pin-2', 'pin-3'])).toBeNull();
});
