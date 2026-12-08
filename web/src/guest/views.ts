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
  films: NightFilmView[];
  error: string;
  query: string;
  art(id: string): string;
}

let screen = '';
let body: HTMLElement | null = null;
let parts: Record<string, HTMLElement> = {};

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
  b.append(headEl, notice, tray, err, el('h3', 'kick', 'Tonight’s films'), sbox, grid, sum, who);
  parts = { head: headEl, notice, tray, sum, who, grid, err };
  return b;
}

function fillLobby(st: GuestState, act: GuestActions) {
  const v = st.view!;
  const mine = v.me?.picks ?? [];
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
  const q = st.query.trim().toLowerCase();
  const films = q ? st.films.filter((f) => f.title.toLowerCase().includes(q)) : st.films;
  parts.grid!.replaceChildren(
    ...(films.length
      ? films.map((f) => {
          const picked = mine.some((p) => p.id === f.id);
          const card = el('button', 'g-film');
          card.type = 'button';
          card.setAttribute('aria-pressed', String(picked));
          card.setAttribute('aria-label', picked ? `Picked: ${f.title}. Tap to take it back` : `Pick ${f.title}`);
          card.disabled = !picked && left === 0;
          card.dataset.film = f.id;
          const art = el('span', 'art p23', `<span class="noart mn-tint t${tintOf(f.id)}" aria-hidden="true">${esc(f.title)}</span><img src="${esc(st.art(f.id))}" alt="" loading="lazy" decoding="async" data-art>`);
          if (picked) art.append(el('span', 'tick', '✓'));
          card.append(art, el('span', 'ct', esc(f.title)), el('span', 'cm', esc(meta(f))));
          card.addEventListener('click', () => void act.pick(f, picked));
          return card;
        })
      : [el('p', 'g-p', st.films.length ? 'No film matches.' : 'Loading tonight’s films…')]),
  );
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
