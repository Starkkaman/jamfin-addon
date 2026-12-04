// Shared pieces: poster and 16:9 cards, rows, section heads, the not-linked card, status lines.
import { ApiError, apiMessage } from './api';
import { esc, frag, sized } from './dom';
import { cardMeta, episodeCode, left } from './format';
import { icons } from './icons';
import { href } from './router';
import type { LibraryItem } from './types';

const progressBar = (p: number) => (p > 0 && p < 1 ? `<span class="prog"><span style="width:${(p * 100).toFixed(1)}%"></span></span>` : '');
const tick = (w: boolean) => (w ? `<span class="tick" role="img" aria-label="Watched">${icons.tick}</span>` : '');

/** Where a card links: items open their detail page (episodes too). */
export const itemHref = (it: LibraryItem) => href('item', it.id);

/** 2:3 poster with title + meta (grid and rows). */
export function posterCard(it: LibraryItem, opts: { meta?: boolean; width?: number } = {}): HTMLElement {
  const img = sized(it.images.primary ?? it.images.thumb, opts.width ?? 240);
  return frag(`<a class="card" href="${itemHref(it)}" aria-label="${esc(it.name)}" data-id="${esc(it.id)}">
    <span class="art p23">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<span class="noart">${esc(it.name)}</span>`}${tick(it.watched)}${progressBar(it.progress)}</span>
    <span class="ct">${esc(it.name)}</span>${opts.meta === false ? '' : `<span class="cm">${esc(cardMeta(it))}</span>`}
  </a>`);
}

/** 16:9 card with progress (Continue watching, Next up, episodes). */
export function wideCard(it: LibraryItem): HTMLElement {
  const img = sized(it.images.thumb ?? it.images.backdrop ?? it.images.primary, 400);
  const title = it.type === 'episode' && it.seriesName ? it.seriesName : it.name;
  const sub = it.type === 'episode' ? `${episodeCode(it)}${it.progress > 0 ? ` · ${left(it)}` : ''}` : left(it);
  return frag(`<a class="card wide" href="${itemHref(it)}" aria-label="${esc(title)}" data-id="${esc(it.id)}">
    <span class="art p169">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<span class="noart">${esc(title)}</span>`}${progressBar(it.progress)}</span>
    <span class="ct">${esc(title)}</span><span class="cm">${esc(sub)}</span>
  </a>`);
}

/** Section with a mono kicker and an optional "See all" link. */
export function section(kicker: string, body: HTMLElement, seeAll?: string): HTMLElement {
  const s = frag(`<section class="sec"><div class="sech"><h2 class="kick">${esc(kicker)}</h2>${seeAll ? `<a class="seeall" href="${seeAll}">See all</a>` : ''}</div></section>`);
  s.append(body);
  return s;
}

/** Horizontal scrolling row. */
export function row(cards: HTMLElement[], cls = ''): HTMLElement {
  const r = frag(`<div class="row ${cls}"></div>`);
  r.append(...cards);
  return r;
}

/** Friendly card for users without a Jellyfin link (and no guest view). */
export function notLinkedCard(): HTMLElement {
  return frag(`<div class="card-note" data-testid="not-linked">
    <h2>Link your Jellyfin account</h2>
    <p>Jamfin shows your own films, progress and watch list once your Home Assistant user is linked to a Jellyfin user. It takes a minute, and the TV can confirm it for you.</p>
    <a class="btn accent" href="#/accounts">Link my account</a>
  </div>`);
}

/** Error state for a failed load (not_linked → the link card). */
export function errorState(err: unknown, retry?: () => void): HTMLElement {
  if (err instanceof ApiError && err.code === 'not_linked') return notLinkedCard();
  const e = frag(`<div class="state err" role="alert"><p>${esc(apiMessage(err))}</p></div>`);
  if (retry) {
    const b = frag(`<button class="btn" type="button">Try again</button>`);
    b.onclick = retry;
    e.append(b);
  }
  return e;
}

export const loading = (label = 'Loading…') => frag(`<div class="state" aria-busy="true"><p>${esc(label)}</p></div>`);
