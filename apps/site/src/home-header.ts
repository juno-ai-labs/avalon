/**
 * The pencil pages' header: the homepage, the audience pages, the marketplace
 * and the page about everything else. One renderer, so a link is added once.
 * Its section links are absolute (`/#who`), so the same markup works on the
 * homepage, where they scroll, and on every other page. Node only.
 */
import { audiencePath, audiences } from './audiences';
import { escapeHtml as escape } from './html';
import { arrow } from './site-icons';

const APP_ORIGIN = 'https://app.rallywith.ai';

const links = [
  { id: 'who', href: '/#who', text: 'Who it’s for' },
  { id: 'developer-mode', href: '/developer-mode/', text: 'Developer mode' },
  { id: 'marketplace', href: '/marketplace/', text: 'Marketplace' },
  { id: 'pricing', href: '/#pricing', text: 'Pricing' },
  { id: 'manual', href: '/help/', text: 'The manual' },
] as const;

export type HomeHeaderLink = (typeof links)[number]['id'];

/**
 * The audience pages, under "Who it’s for". CSS opens the list on hover and
 * when focus is inside it, so it needs no script; a tap on the link itself
 * still goes to the homepage grid, which lists the same pages.
 */
const audienceMenu = `<ul class="home-nav-menu">${audiences.map(({ slug, name }) =>
  `<li><a href="${audiencePath(slug)}">${escape(name)}</a></li>`).join('')}</ul>`;

/**
 * `current` marks one link: as the page itself (`page`), or as the section a
 * page sits in (`true`), when the page names itself in a breadcrumb.
 */
export function renderHomeHeader(current?: { link: HomeHeaderLink; as: 'page' | 'true' }): string {
  const link = ({ id, href, text }: (typeof links)[number]): string =>
    `<a href="${href}"${current?.link === id ? ` aria-current="${current.as}"` : ''}>${text}</a>`;
  return '<header class="home-header" id="top"><a class="home-logo" href="/" aria-label="Rally home"><img src="/brand/rally-mark-ink.svg" width="32" height="32" alt="" />rally</a>'
    + `<nav class="home-nav" aria-label="Primary">${links.map((entry) =>
      entry.id === 'who' ? `<div class="home-nav-group">${link(entry)}${audienceMenu}</div>` : link(entry)).join('')}</nav>`
    + `<a class="header-login" data-site-action="sign-in-header" href="${APP_ORIGIN}">Open Rally <span aria-hidden="true">${arrow}</span></a></header>`;
}
