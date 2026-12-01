// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHomeHeader } from '../src/home-header';

const group = (): HTMLElement => document.querySelector<HTMLElement>('.home-nav-group')!;
const escape = (): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); };

beforeEach(async () => {
  vi.resetModules();
  document.body.innerHTML = `${renderHomeHeader()}<a id="after" href="/">after</a>`;
  await import('../src/home-header-menu');
});

describe('the header’s audience menu', () => {
  it('closes on Escape from inside it, returning focus to “Who it’s for”', () => {
    document.querySelector<HTMLElement>('.home-nav-menu a')!.focus();
    escape();
    expect(group().dataset.dismissed).toBe('');
    expect(document.activeElement?.textContent).toBe('Who it’s for');
  });

  it('opens again once focus leaves the group', () => {
    document.querySelector<HTMLElement>('.home-nav-group > a')!.focus();
    escape();
    expect(group().dataset.dismissed).toBe('');
    document.getElementById('after')!.focus();
    expect(group().dataset.dismissed).toBeUndefined();
  });

  it('opens again once the pointer leaves the group', () => {
    document.querySelector<HTMLElement>('.home-nav-group > a')!.focus();
    escape();
    group().dispatchEvent(new Event('pointerleave'));
    expect(group().dataset.dismissed).toBeUndefined();
  });

  it('ignores Escape while the menu is closed, so a later hover still opens it', () => {
    escape();
    expect(group().dataset.dismissed).toBeUndefined();
  });
});
