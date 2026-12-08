// Guest page screens: name entry and the lobby (picks from tonight's films, the guest's own next step first) are the
// guest's own; the game itself (picks reveal + bracket, match, tie + coin, result, champion) is the panel's screens
// (web/src/night/game.ts) through the night/core.ts seam, minus the host strip, trailers, Play on the TV and Open in
// Jellyfin. No inline styles (CSP style-src 'self').
import { el, esc } from '../dom';
import type { NightFilmView, NightView } from '../../../server/src/guest/protocol.js';
import { patch, tick, type Screen } from '../night/core';
import { bracketScreen, championScreen, head, matchScreen } from '../night/game';
import { artFallback, playerRow, settingsSummary } from '../night/parts';
import { tintOf } from '../night/core';
import type { GuestActions } from './main';

export interface GuestState {
  status: 'connecting' | 'name' | 'joined' | 'ended' | 'out';
  name: string | null;
  view: NightView | null;
  /** performance.now() when the view arrived (countdowns run locally from there). */
  viewAt: number;
  /** Tonight's films loaded so far (pages of guest.films, in order) and how many there are in all. */
  films: NightFilmView[];
  total: number;
  filmsLoading: boolean;
  /** Picks / take-backs sent but not answered yet: shown at once. */
  pending: Map<string, { film: NightFilmView; on: boolean }>;
  error: string;
  query: string;
  art(id: string, w?: number): string;
}

let screen = '';
let body: HTMLElement | null = null;
let parts: Record<string, HTMLElement> = {};
/** The lobby grid's cards by film id: made once, then only their state changes (a view used to rebuild all of them,
 *  every poster with it). */
let cards = new Map<string, HTMLButtonElement>();
let gridKey: unknown[] = [];
let more: IntersectionObserver | null = null;
const GRID_ART_W = 240;

const meta = (f: NightFilmView) => [f.year, f.runtimeMin ? `${f.runtimeMin} min` : null, f.officialRating].filter(Boolean).join(' · ');

function top(st: GuestState): HTMLElement {
  const bar = el('header', 'g-top');
  const title = st.view?.theme && st.view.theme.kind !== 'any' ? `Movie night · ${st.view.theme.name}` : 'Movie night';
  bar.append(el('h1', '', esc(title)));
  if (st.name) bar.append(el('span', 'g-me', esc(st.name)));
  return bar;
}

function message(h: string, p: string): HTMLElement {
  const b = el('section', 'g-body');
  b.append(el('h2', 'g-h', esc(h)), el('p', 'g-p', esc(p)));
  return b;
}

function nameForm(st: GuestState, act: GuestActions): HTMLElement {
  const b = el('section', 'g-body');
  const form = el('form', 'g-form');
  const label = el('label', 'kick', 'Your name');
  label.htmlFor = 'g-name';
  const input = el('input', 'g-in');
  input.id = 'g-name';
  input.name = 'name';
  input.maxLength = 20;
  input.setAttribute('autocomplete', 'nickname');
  input.required = true;
  const go = el('button', 'btn accent big', 'Join');
  go.type = 'submit';
  const err = el('p', 'g-err');
  err.setAttribute('role', 'alert');
  form.append(label, input, go, err);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (name) void act.join(name);
  });
  b.append(el('h2', 'g-h', 'Join movie night'), el('p', 'g-p', 'Pick films with everyone, then vote until one wins. Type the name the others will see.'), form);
  parts = { err };
  queueMicrotask(() => input.focus());
  return b;
}

function lobbySkeleton(act: GuestActions): HTMLElement {
  const b = el('section', 'nightv g-night');
  b.dataset.screen = 'lobby';
  const headEl = el('div', 'mn-head');
  const notice = el('div');
  const tray = el('div', 'g-tray');
  const sum = el('div', 'mn-sum');
  const who = el('div', 'mn-box');
  const sbox = el('label', 'sbox');
  const q = el('input');
  q.type = 'search';
  q.placeholder = 'Search tonight’s films';
  q.setAttribute('aria-label', 'Search tonight’s films');
  q.addEventListener('input', () => act.search(q.value));
  sbox.append(q);
  sbox.classList.add('g-search');
  const err = el('p', 'g-err');
  err.setAttribute('role', 'alert');
  const grid = el('div', 'g-grid');
  artFallback(grid);
  // Near the end of the loaded films: ask for the next page.
  const end = el('div', 'g-end');
  end.setAttribute('aria-hidden', 'true');
  more?.disconnect();
  more = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && act.more(), { rootMargin: '1200px 0px' });
  more.observe(end);
  cards = new Map();
  gridKey = [];
  b.append(headEl, notice, tray, err, el('h3', 'kick', 'Tonight’s films'), sbox, grid, end, sum, who);
  parts = { head: headEl, notice, tray, sum, who, grid, err, end };
  return b;
}

function filmCard(f: NightFilmView, st: GuestState, act: GuestActions): HTMLButtonElement {
  let card = cards.get(f.id);
  if (card) return card;
  card = el('button', 'g-film');
  card.type = 'button';
  card.dataset.film = f.id;
  const art = el('span', 'art p23', `<span class="noart mn-tint t${tintOf(f.id)}" aria-hidden="true">${esc(f.title)}</span><img src="${esc(st.art(f.id, GRID_ART_W))}" alt="" loading="lazy" decoding="async" data-art>`);
  card.append(art, el('span', 'ct', esc(f.title)), el('span', 'cm', esc(meta(f))));
  const c = card;
  c.addEventListener('click', () => void act.pick(f, c.getAttribute('aria-pressed') === 'true'));
  cards.set(f.id, card);
  return card;
}

/** A card's picked / disabled state (touches the DOM only when it changed). */
function setCard(card: HTMLButtonElement, title: string, picked: boolean, off: boolean) {
  if (card.getAttribute('aria-pressed') !== String(picked)) {
    card.setAttribute('aria-pressed', String(picked));
    card.setAttribute('aria-label', picked ? `Picked: ${title}. Tap to take it back` : `Pick ${title}`);
    const art = card.querySelector('.art')!;
    if (picked) art.append(el('span', 'tick', '✓'));
    else art.querySelector('.tick')?.remove();
  } else if (!card.hasAttribute('aria-label')) {
    card.setAttribute('aria-label', `Pick ${title}`);
  }
  if (card.disabled !== off) card.disabled = off;
}

function fillLobby(st: GuestState, act: GuestActions) {
  const v = st.view!;
  let mine = v.me?.picks ?? [];
  for (const [id, p] of st.pending) mine = p.on ? (mine.some((f) => f.id === id) ? mine : [...mine, p.film]) : mine.filter((f) => f.id !== id);
  const left = Math.max(0, v.picksEach - mine.length);
  patch(parts.head!, head(v, left ? `Pick ${left} more film${left === 1 ? '' : 's'}` : 'Your picks are in', left ? `${mine.length} of ${v.picksEach} picked. Your picks stay secret until the reveal.` : 'Waiting for the others and the host to start.'));
  parts.head!.classList.toggle('done', !left);
  parts.notice!.replaceChildren(
    ...(v.me?.dropped.length ? [el('p', 'g-note warn', `No longer fits tonight: ${esc(v.me.dropped.map((f) => f.title).join(', '))}. Pick again.`)] : []),
  );
  parts.tray!.replaceChildren(
    ...mine.map((f) => {
      const b = el('button', 'mn-chip', `<span>${esc(f.title)}</span><b aria-hidden="true">×</b>`);
      b.type = 'button';
      b.setAttribute('aria-label', `Take back ${f.title}`);
      b.addEventListener('click', () => void act.pick(f, true));
      return b;
    }),
  );
  parts.err!.textContent = st.error;
  patch(parts.sum!, `<span class="kick">TONIGHT</span><span class="v">${esc(settingsSummary(v))}</span>`);
  patch(parts.who!, `<span class="kick">PLAYERS · ${v.players.length} OF ${v.maxPlayers}</span>${v.players.map((p) => playerRow(p, v)).join('')}`);
  // The search narrows what's loaded at once; the server's answer for it follows (main.ts).
  const q = st.query.trim().toLowerCase();
  const films = q ? st.films.filter((f) => f.title.toLowerCase().includes(q)) : st.films;
  const empty = films.length ? '' : !st.filmsLoading && (st.films.length || q) ? 'No film matches.' : 'Loading tonight’s films…';
  const key = [st.films, q, empty];
  if (key.some((k, i) => k !== gridKey[i])) {
    gridKey = key;
    parts.grid!.replaceChildren(...(films.length ? films.map((f) => filmCard(f, st, act)) : [el('p', 'g-p', empty)]));
    // Observe again: a page that still leaves the end in reach asks for the next one.
    if (more && parts.end) {
      more.unobserve(parts.end);
      more.observe(parts.end);
    }
  }
  const ids = new Set(mine.map((p) => p.id));
  for (const f of films) {
    const picked = ids.has(f.id);
    setCard(cards.get(f.id)!, f.title, picked, !picked && left === 0);
  }
}

/** The panel's game screen for this phase (kept across views so animations and the reveal run once). */
let game: Screen | null = null;
const gameKind = (v: NightView) => (v.phase === 'bracket' ? 'bracket' : v.phase === 'champion' ? 'champion' : 'match');

export function render(root: HTMLElement, st: GuestState, act: GuestActions) {
  const v = st.view;
  const key = st.status !== 'joined' ? st.status : !v ? 'wait' : v.phase === 'lobby' ? 'lobby' : `game:${gameKind(v)}`;
  if (key === screen && body) {
    // Same screen: update in place (keeps focus in the name box / search field, running animations).
    if (key === 'name') parts.err!.textContent = st.error;
    else if (key === 'lobby') fillLobby(st, act);
    else if (game && v) {
      game.update(v);
      tick(body);
    }
    return;
  }
  screen = key;
  parts = {};
  game?.dispose?.();
  game = null;
  switch (st.status) {
    case 'connecting':
      body = message('Connecting…', 'Getting tonight’s movie night.');
      break;
    case 'ended':
      body = message('This movie night is over', 'The link has ended. Ask the host for a new one if the night is still on.');
      break;
    case 'out':
      body = message('The host took you out', 'You’re no longer in tonight’s movie night. Ask the host if that was a mistake.');
      break;
    case 'name':
      body = nameForm(st, act);
      break;
    default:
      if (!v) body = message('Joining…', 'Taking your seat.');
      else if (v.phase === 'lobby') {
        body = lobbySkeleton(act);
        fillLobby(st, act);
      } else {
        const k = gameKind(v);
        game = k === 'bracket' ? bracketScreen() : k === 'champion' ? championScreen() : matchScreen();
        body = el('div', 'nightv g-night');
        body.append(game.el);
        game.update(v);
        tick(body);
        window.scrollTo({ top: 0 });
      }
  }
  root.replaceChildren(top(st), body);
}
