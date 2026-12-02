import { expect, it } from 'vitest';
import { primaryArtifact } from '../src/primary-artifact';

const file = { resourceId: 'file', kind: 'file' };
const site = { resourceId: 'site', kind: 'site' };
const second = { resourceId: 'second', kind: 'site' };

it('shows the artifact asked for, else the first site, else the first artifact', () => {
  expect(primaryArtifact([file, site, second], 'second')).toBe(second);
  expect(primaryArtifact([file, site, second])).toBe(site);
  expect(primaryArtifact([file, site], 'gone')).toBe(site);
  expect(primaryArtifact([file])).toBe(file);
  expect(primaryArtifact([])).toBeUndefined();
});
