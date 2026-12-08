// #/night Movie night, played in the add-on (night2.*; the TV is never controlled during the game). The server
// pushes one NightView per viewer on every change; this view picks the screen from its phase and patches it:
// idle (open a lobby) · lobby (theme, host filters, players, Start / End, join) · #/night/pick the film browser ·
// bracket (the picks flip over, then the bracket) · match / countdown / tie / reveal (one screen: vote, result,
// coin flip) · champion (Play on the TV). The latest view and the heartbeat live at module level, so a trailer on
// this device (#/trailer/<id>) doesn't make the player go away.
import '../night.css';
import { el, esc } from '../dom';
import { menu } from '../menu';
import { browserScreen } from '../night/browser';
import { inviteGuest } from '../night/invite';
import { bracketScreen, championScreen, matchScreen } from '../night/game';
import { countdownSecs, NIGHT_MESSAGES, nightError, playerRow, sheet, themeName, toast } from '../night/parts';
import { quiet, switchHtml } from '../remote';
import { go, href, type Route, type View } from '../router';
import type { NightMaxRating, NightThemesReply, NightView } from '../types';
import { onMessage, request, session } from '../ws';

export interface Screen {
  kind: string;
  el: HTMLElement;
  update(nv: NightView): void;
  dispose?(): void;
}

// ---------- module state: the latest view, the countdown clock, the heartbeat ----------

let latest: NightView | null = null;
/** performance.now() when the current countdown fires (null = none / paused). */
export const clock: { ends: number | null; ms: number } = { ends: null, ms: 0 };
const viewSubs = new Set<() => void>();
/** Why the first view didn't come (the add-on refused night2.view). */
let viewError: string | null = null;
let droppedSig = '';
let started = false;

function apply(nv: NightView) {
  if (latest && nv.v < latest.v && nv.phase === latest.phase) return;
  latest = nv;
  viewError = null;
  clock.ends = nv.countdown && !nv.paused ? performance.now() + nv.countdown.leftMs : null;
  clock.ms = nv.countdown?.ms ?? 0;
  const d = nv.me?.dropped ?? [];
  const sig = d.map((f) => f.id).join(',');
  if (sig && sig !== droppedSig) toast(d.length === 1 ? `The new settings took “${d[0]!.title}” out of your picks. Pick another film.` : `The new settings took ${d.length} films out of your picks. Pick again.`);
  droppedSig = sig;
  for (const fn of [...viewSubs]) fn();
}

export async function askView() {
  const r = await request({ type: 'night2.view' });
  const d = r.ok ? (r.data as NightView | { view?: NightView } | undefined) : undefined;
  if (d && 'phase' in d) apply(d);
  else if (d && 'view' in d && d.view) apply(d.view);
  else if (!r.ok && r.code !== 'disconnected' && !latest) {
    viewError = nightError(r.code, r.error);
    for (const fn of [...viewSubs]) fn();
  }
}

function startOnce() {
  if (started) return;
  started = true;
  onMessage((m) => {
    if (m.type === 'night2') apply(m.view);
    if (m.type === 'hello') void askView();
  });
  // Presence: every 15 s while the app is open and this viewer has a seat (a trailer here doesn't count as away).
  window.setInterval(() => {
    if (latest?.me && latest.phase !== 'idle' && document.visibilityState === 'visible') void request({ type: 'night2.heartbeat' });
  }, 15_000);
}

/** Send a night command; returns a friendly error line or null. */
export async function nightSend(msg: { type: string; [k: string]: unknown }): Promise<string | null> {
  const r = await request(msg);
  if (r.ok) {
    const d = r.data as { view?: NightView } | NightView | undefined;
    if (d && 'phase' in d) apply(d);
    else if (d && 'view' in d && d.view) apply(d.view);
    return null;
  }
  return nightError(r.code, r.error);
}

/** "End" asks for a second tap within 4 s. */
export function twoTap(b: HTMLButtonElement, then: () => void, ask = 'Tap again to end the night') {
  if (b.dataset.armed) {
    delete b.dataset.armed;
    b.textContent = b.dataset.label ?? 'End';
    then();
    return;
  }
  b.dataset.label = b.textContent ?? '';
  b.dataset.armed = '1';
  b.textContent = ask;
  window.setTimeout(() => {
    if (!b.dataset.armed) return;
    delete b.dataset.armed;
    b.textContent = b.dataset.label ?? 'End';
  }, 4000);
}

/** innerHTML only when it changed (keeps focus, scroll and running animations elsewhere). */
export function patch(e: HTMLElement | null, html: string) {
  if (!e) return;
  const k = e as HTMLElement & { _h?: string };
  if (k._h === html) return;
  k._h = html;
  e.innerHTML = html;
}

/** Live countdown text: [data-cd="Results in {n}"] (+ data-wait shown while the count hasn't started). */
function tick(root: ParentNode) {
  for (const c of root.querySelectorAll<HTMLElement>('[data-cd]')) {
    const n = clock.ends === null ? null : countdownSecs(clock.ends, clock.ms);
    const t = n === null ? (c.dataset.wait ?? '') : c.dataset.cd!.replace('{n}', String(n));
    if (c.textContent !== t) c.textContent = t;
  }
}

// ---------- the view ----------

export function nightView(r: Route): View {
  startOnce();
  const root = el('div', 'nightv');
  let sub = r.arg;
  let screen: Screen | null = null;

  const kindOf = (nv: NightView | null): string => {
    if (!nv) return 'loading';
    switch (nv.phase) {
      case 'idle':
        return 'idle';
      case 'lobby':
        return sub === 'pick' && nv.me ? 'browse' : 'lobby';
      case 'bracket':
        return 'bracket';
      case 'champion':
        return 'champion';
      default:
        return 'match';
    }
  };
  const make = (kind: string): Screen => {
    switch (kind) {
      case 'idle':
        return idleScreen();
      case 'lobby':
        return lobbyScreen();
      case 'browse':
        return browserScreen();
      case 'bracket':
        return bracketScreen();
      case 'match':
        return matchScreen();
      case 'champion':
        return championScreen();
      default:
        return { kind, el: el('div', 'state', `<p>${esc(viewError ?? 'Loading the movie night…')}</p>`), update() {} };
    }
  };
  const show = () => {
    if (sub === 'pick' && latest && (latest.phase !== 'lobby' || !latest.me)) {
      sub = '';
      go(href('night'), true);
    }
    const kind = kindOf(latest);
    if (!screen || screen.kind !== kind || (kind === 'loading' && viewError)) {
      screen?.dispose?.();
      screen = make(kind);
      root.replaceChildren(screen.el);
      if (kind !== 'loading') window.scrollTo({ top: 0 });
    }
    if (latest) screen.update(latest);
    tick(root);
  };

  viewSubs.add(show);
  const timer = window.setInterval(() => tick(root), 200);
  show();
  void askView();
  return {
    el: root,
    title: 'Movie night',
    nav: 'night',
    update(nr) {
      if (nr.name !== 'night') return false;
      sub = nr.arg;
      show();
      return true;
    },
    dispose() {
      viewSubs.delete(show);
      clearInterval(timer);
      screen?.dispose?.();
      document.querySelector('.mn-scrim')?.remove();
    },
  };
}

// ---------- idle: open a lobby ----------

const nameField = (id: string) => `<label class="sr" for="${id}">Your name</label><input id="${id}" class="mn-input" data-p="name" type="text" maxlength="20" autocomplete="nickname" value="${esc((session.user?.name ?? '').slice(0, 20))}" placeholder="Your name">`;

async function join(page: HTMLElement, b: HTMLButtonElement) {
  const name = page.querySelector<HTMLInputElement>('[data-p=name]')?.value.trim() ?? '';
  if (!name) return quiet(page.querySelector('[data-p=msg]')!, NIGHT_MESSAGES.name!);
  b.disabled = true;
  const err = await nightSend({ type: 'night2.join', name });
  b.disabled = false;
  if (err) quiet(page.querySelector('[data-p=msg]')!, err);
}

function idleScreen(): Screen {
  const page = el('div', 'mn-screen');
  page.dataset.screen = 'idle';
  page.innerHTML = `<div class="mn-head"><span class="kick ink">MOVIE NIGHT</span><h2>The bracket game</h2>
      <p class="sub">Everyone picks films in secret, they face off two at a time, and the last one standing is tonight’s film.</p></div>
    <div class="mn-box"><div class="mn-join">${nameField('mn-name0')}
      <button type="button" class="btn big gold" data-act="open">Open the lobby</button>
      <p class="mn-why">You’ll be the host. Others join from their own Jamfin panel. The TV stays as it is until the end.</p></div></div>
    <p class="quiet" data-p="msg" role="status"></p>`;
  page.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act=open]');
    if (b) void join(page, b);
  });
  return { kind: 'idle', el: page, update() {} };
}

// ---------- lobby ----------

const LADDER: (NightMaxRating | null)[] = ['G', 'PG', 'PG-13', 'R', null];
const LENGTHS: [number | null, string][] = [
  [null, 'Any'],
  [90, 'Up to 1 h 30'],
  [120, 'Up to 2 h'],
  [150, 'Up to 2 h 30'],
  [180, 'Up to 3 h'],
];
const lengthLabel = (m: number | null) => LENGTHS.find((l) => l[0] === m)?.[1] ?? `Up to ${m} min`;

function lobbyScreen(): Screen {
  const page = el('div', 'mn-screen');
  page.dataset.screen = 'lobby';
  page.innerHTML = `<div class="mn-head" data-s="head"></div>
    <div class="mn-lobby">
      <div><div data-s="mine"></div><div class="mn-box" data-s="settings"></div></div>
      <div><div class="mn-box" data-s="players"></div><div class="mn-actions" data-s="host"></div></div>
    </div>
    <p class="quiet" data-p="msg" role="status"></p>`;
  const $ = (k: string) => page.querySelector<HTMLElement>(`[data-s=${k}]`);
  const msg = page.querySelector<HTMLElement>('[data-p=msg]')!;
  let nv: NightView | null = null;
  const run = async (m: { type: string; [k: string]: unknown }) => {
    const err = await nightSend(m);
    if (err) quiet(msg, err);
  };

  const update = (v: NightView) => {
    nv = v;
    const me = v.me;
    const host = !!me?.host;
    const f = v.filters;
    patch($('head'), `<span class="kick ink">MOVIE NIGHT · LOBBY</span><h2>The lobby is open</h2>
      <p class="sub">Pick ${v.picksEach === 1 ? '1 film' : `${v.picksEach} films`} each. Nobody sees the picks until the reveal.</p>`);
    // own picks, or the join card
    if (me) {
      const n = me.picks.length;
      const done = n >= v.picksEach;
      patch($('mine'), `<div class="mn-box"><span class="kick">YOUR PICKS · ${n} OF ${v.picksEach}</span>
        ${me.picks.map((p) => `<div class="mn-row"><span class="lab">${esc(p.title)}</span><span class="val">${esc(p.year ?? '')}</span></div>`).join('')}
        <div class="mn-join"><a class="btn big ${done ? '' : 'gold'}" href="${href('night', 'pick')}" data-testid="night-pick">${done ? 'Change my picks' : n ? 'Pick more films' : 'Pick films'}</a></div></div>`);
    } else {
      const full = v.players.length >= v.maxPlayers;
      patch($('mine'), `<div class="mn-box"><span class="kick">JOIN TONIGHT</span><div class="mn-join">
        ${full ? '<p>The night is full.</p>' : `${nameField('mn-name1')}<button type="button" class="btn big gold" data-act="join">Join the night</button>`}</div></div>`);
    }
    // settings: buttons for the host, values for everyone else
    const row = (act: string, label: string, val: string, hint = '') =>
      host
        ? `<button type="button" class="mn-row" data-act="${act}"${act === 'length' ? ' aria-haspopup="menu"' : act === 'theme' ? ' aria-haspopup="dialog"' : ''}><span class="lab">${label}${hint ? `<small>${hint}</small>` : ''}</span><span class="val">${esc(val)}</span></button>`
        : `<div class="mn-row"><span class="lab">${label}</span><span class="val">${esc(val)}</span></div>`;
    patch($('settings'), `<span class="kick">${host ? 'TONIGHT · YOU’RE THE HOST' : 'TONIGHT'}</span>
      ${row('theme', 'Theme', themeName(v.theme), host ? 'Tap to change' : '')}
      ${
        host
          ? `<div class="mn-row" style="border-bottom:0"><span class="lab">Max age rating</span></div>
             <div class="mn-ladder" role="group" aria-label="Max age rating">${LADDER.map((r) => `<button type="button" data-rating="${r ?? ''}" aria-pressed="${f.maxRating === r}">${r ?? 'Any'}</button>`).join('')}</div>`
          : row('', 'Max age rating', f.maxRating ?? 'Any')
      }
      ${host ? `<div class="mn-row"><span class="lab">Unwatched only</span>${switchHtml(f.unwatchedOnly, 'Unwatched only', 'data-act="unwatched"')}</div>` : row('', 'Unwatched only', f.unwatchedOnly ? 'Yes' : 'No')}
      ${row('length', 'Max length', lengthLabel(f.maxMinutes))}
      ${
        host
          ? `<div class="mn-row"><span class="lab">Picks per player</span><span class="stepper">
              <button type="button" class="sbtn" data-act="fewer" aria-label="Fewer picks" ${v.picksEach <= 1 ? 'disabled' : ''}>−</button><span class="sval" aria-live="polite">${v.picksEach}</span><button type="button" class="sbtn" data-act="more" aria-label="More picks" ${v.picksEach >= 5 ? 'disabled' : ''}>+</button></span></div>`
          : row('', 'Picks per player', String(v.picksEach))
      }`);
    const ready = v.players.filter((p) => p.ready).length;
    patch($('players'), `<span class="kick">PLAYERS · ${v.players.length} OF ${v.maxPlayers}${v.players.length ? ` · ${ready} READY` : ''}</span>
      ${v.players.map((p) => playerRow(p, v, { remove: host && p.kind === 'guest' })).join('') || '<div class="mn-row"><span class="lab dim">Nobody has joined yet.</span></div>'}`);
    patch($('host'), host
      ? `<button type="button" class="btn big gold" data-act="start" ${v.canStart ? '' : 'disabled'}>Start the night</button>
         <p class="mn-why" data-testid="start-why">${v.canStart ? 'Or wait: it starts by itself when everyone has all their picks.' : 'Start needs at least 2 different films picked. It also starts by itself when everyone has all their picks.'}</p>
         <button type="button" class="btn" data-act="invite" aria-haspopup="dialog">Invite a guest</button>
         <button type="button" class="btn" data-act="end">End the night</button>`
      : me
        ? '<p class="mn-why">The host starts the night. It also starts by itself when everyone has all their picks.</p>'
        : '');
  };

  page.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act],button[data-rating]');
    if (!b || !nv) return;
    if (b.dataset.rating !== undefined) return void run({ type: 'night2.host.filters', filters: { maxRating: (b.dataset.rating || null) as NightMaxRating | null } });
    const v = nv;
    switch (b.dataset.act) {
      case 'join':
        return void join(page, b);
      case 'theme':
        return void themeSheet(v, run);
      case 'unwatched':
        return void run({ type: 'night2.host.filters', filters: { unwatchedOnly: !v.filters.unwatchedOnly } });
      case 'length':
        return menu(b, [{ title: 'MAX LENGTH', options: LENGTHS.map(([m, l]) => ({ label: l, value: String(m ?? ''), on: m === v.filters.maxMinutes })) }], (val) => {
          void run({ type: 'night2.host.filters', filters: { maxMinutes: val ? Number(val) : null } });
        });
      case 'fewer':
      case 'more':
        return void run({ type: 'night2.host.picks', n: v.picksEach + (b.dataset.act === 'more' ? 1 : -1) });
      case 'start':
        return void run({ type: 'night2.host.start' });
      case 'end':
        return twoTap(b, () => void run({ type: 'night2.host.end' }));
      case 'invite':
        return void inviteGuest((t) => quiet(msg, t));
      case 'remove':
        return twoTap(b, () => void run({ type: 'night2.host.remove', playerId: b.dataset.player! }), 'Tap again to take them out');
    }
  });
  return { kind: 'lobby', el: page, update };
}

async function themeSheet(nv: NightView, run: (m: { type: string; [k: string]: unknown }) => Promise<void>) {
  const r = await request({ type: 'night2.themes' });
  const themes = r.ok ? (r.data as NightThemesReply).themes : [];
  const list = themes.some((t) => t.kind === 'any') ? themes : [{ id: 'any', name: 'Anything', kind: 'any' as const, group: null }, ...themes];
  sheet(
    'THEME',
    list.map((t) => ({ value: t.id, label: themeName(t), on: t.id === nv.theme.id, note: t.kind === 'genre' ? 'GENRE' : t.kind === 'category' ? (t.group ?? '').toUpperCase() : '' })),
    (id) => void run({ type: 'night2.host.theme', themeId: id }),
  );
}
