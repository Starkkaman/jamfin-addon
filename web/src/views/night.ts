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
import { bracketScreen, championScreen, head, matchScreen } from '../night/game';
import { clock, nightSend, patch, setClock, setNightHost, tick, twoTap, type ChampionExtras, type Screen } from '../night/core';
import { LENGTHS, lengthLabel, NIGHT_MESSAGES, nightError, playerRow, settingsSummary, sheet, themeName, toast } from '../night/parts';
import { onPlayState, playOnTv, showLine, syncButtons } from '../play';
import { quiet, switchHtml } from '../remote';
import { go, href, type Route, type View } from '../router';
import type { NightJellyfinReply, NightMaxRating, NightThemesReply, NightView } from '../types';
import { onMessage, request, session } from '../ws';

export { clock, nightSend, patch, twoTap, type Screen };

// ---------- module state: the latest view, the countdown clock, the heartbeat ----------

let latest: NightView | null = null;
const viewSubs = new Set<() => void>();
/** Why the first view didn't come (the add-on refused night2.view). */
let viewError: string | null = null;
let droppedSig = '';
let started = false;

function apply(nv: NightView) {
  if (latest && nv.v < latest.v && nv.phase === latest.phase) return;
  latest = nv;
  viewError = null;
  setClock(nv);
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

/** Champion extras for HA users: Play on the TV (the only time the TV is asked anything) and Open in Jellyfin. */
function championExtras(): ChampionExtras {
  let mounted: HTMLElement | null = null;
  const off = onPlayState(() => {
    if (mounted) syncButtons(mounted);
  });
  return {
    html: () => `<div class="mn-two"><button type="button" class="btn big gold" data-act="play" data-play data-testid="night-play">Play on the TV</button>
      <a class="btn big" data-testid="night-jellyfin" target="_blank" rel="noopener noreferrer" hidden>Open in Jellyfin</a></div>`,
    mount(page) {
      mounted = page;
      syncButtons(page);
      void request({ type: 'night2.jellyfin' }).then((r) => {
        const a = page.querySelector<HTMLAnchorElement>('[data-testid=night-jellyfin]');
        if (!a || !r.ok) return;
        a.href = (r.data as NightJellyfinReply).url;
        a.hidden = false;
      });
    },
    async click(b, id, line) {
      if (b.dataset.act !== 'play' || !(b instanceof HTMLButtonElement)) return false;
      const o = await playOnTv(id, { button: b });
      showLine(line, o.ok ? (o.note ? `Playing on the TV. ${o.note}` : 'Playing on the TV.') : o.busy ? null : o.message, o.ok ? 'ok' : 'err');
      return true;
    },
    dispose: off,
  };
}

function startOnce() {
  if (started) return;
  started = true;
  setNightHost({
    request: (m) => request(m),
    trailer: (id) => href('trailer', id),
    myName: () => session.user?.name ?? '',
    champion: championExtras,
    apply,
  });
  onMessage((m) => {
    if (m.type === 'night2') apply(m.view);
    if (m.type === 'hello') void askView();
  });
  // Presence: every 15 s while the app is open and this viewer has a seat (a trailer here doesn't count as away).
  window.setInterval(() => {
    if (latest?.me && latest.phase !== 'idle' && document.visibilityState === 'visible') void request({ type: 'night2.heartbeat' });
  }, 15_000);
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
      <p class="sub">Secret picks, head to head, one winner.</p></div>
    <p>Everyone picks films in secret, they face off two at a time, and the last one standing is tonight’s film.</p>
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

/** The host's settings (inside the settings sheet). */
function settingsHtml(v: NightView): string {
  const f = v.filters;
  return `<button type="button" class="mn-row" data-act="theme" aria-haspopup="dialog"><span class="lab">Theme</span><span class="val">${esc(themeName(v.theme))}</span></button>
    <div class="mn-row mn-flat"><span class="lab">Max age rating</span></div>
    <div class="mn-ladder" role="group" aria-label="Max age rating">${LADDER.map((r) => `<button type="button" data-rating="${r ?? ''}" aria-pressed="${f.maxRating === r}">${r ?? 'Any'}</button>`).join('')}</div>
    <div class="mn-row"><span class="lab">Unwatched only</span>${switchHtml(f.unwatchedOnly, 'Unwatched only', 'data-act="unwatched"')}</div>
    <button type="button" class="mn-row" data-act="length" aria-haspopup="menu"><span class="lab">Max length</span><span class="val">${esc(lengthLabel(f.maxMinutes))}</span></button>
    <div class="mn-row"><span class="lab">Picks per player</span><span class="stepper">
      <button type="button" class="sbtn" data-act="fewer" aria-label="Fewer picks" ${v.picksEach <= 1 ? 'disabled' : ''}>−</button><span class="sval" aria-live="polite">${v.picksEach}</span><button type="button" class="sbtn" data-act="more" aria-label="More picks" ${v.picksEach >= 5 ? 'disabled' : ''}>+</button></span></div>`;
}

function lobbyScreen(): Screen {
  const page = el('div', 'mn-screen');
  page.dataset.screen = 'lobby';
  page.innerHTML = `<div class="mn-head" data-s="head"></div>
    <div class="mn-lobby">
      <div><div data-s="mine"></div><div data-s="settings"></div></div>
      <div><div class="mn-box" data-s="players"></div><div class="mn-actions" data-s="host"></div></div>
    </div>
    <p class="quiet" data-p="msg" role="status"></p>`;
  const $ = (k: string) => page.querySelector<HTMLElement>(`[data-s=${k}]`);
  const msg = page.querySelector<HTMLElement>('[data-p=msg]')!;
  let nv: NightView | null = null;
  /** The open settings sheet (host), patched on every view. */
  let settings: { scrim: HTMLElement; body: HTMLElement; close(): void } | null = null;
  const run = async (m: { type: string; [k: string]: unknown }) => {
    const err = await nightSend(m);
    if (err) quiet(msg, err);
  };

  const update = (v: NightView) => {
    nv = v;
    const me = v.me;
    const host = !!me?.host;
    patch($('head'), head(v, 'The lobby is open', `Pick ${v.picksEach === 1 ? '1 film' : `${v.picksEach} films`} each. Nobody sees the picks until the reveal.`));
    // the player's own next action first: pick, or the picks are in, or join
    if (me) {
      const n = me.picks.length;
      const done = n >= v.picksEach;
      patch($('mine'), done
        ? `<div class="mn-next done" data-testid="night-next"><div class="mn-next-t"><span class="big">Your picks are in</span>
             <span class="dim">${esc(me.picks.map((p) => p.title).join(' · '))}</span></div>
             <a class="btn" href="${href('night', 'pick')}" data-testid="night-pick">Change</a></div>`
        : `<div class="mn-next" data-testid="night-next"><a class="btn big gold" href="${href('night', 'pick')}" data-testid="night-pick">Pick films <span class="num">(${n} of ${v.picksEach})</span></a></div>`);
    } else {
      const full = v.players.length >= v.maxPlayers;
      patch($('mine'), `<div class="mn-box"><span class="kick">JOIN TONIGHT</span><div class="mn-join">
        ${full ? '<p>The night is full.</p>' : `${nameField('mn-name1')}<button type="button" class="btn big gold" data-act="join">Join the night</button>`}</div></div>`);
    }
    // tonight's settings in one row; the host opens the sheet
    patch($('settings'), host
      ? `<button type="button" class="mn-sum" data-act="settings" aria-haspopup="dialog" data-testid="night-settings"><span class="kick">TONIGHT · YOU’RE THE HOST</span><span class="v">${esc(settingsSummary(v))}</span><span class="go" aria-hidden="true">›</span></button>`
      : `<div class="mn-sum"><span class="kick">TONIGHT</span><span class="v">${esc(settingsSummary(v))}</span></div>`);
    if (settings) {
      if (host) patch(settings.body, settingsHtml(v));
      else settings.close();
    }
    const ready = v.players.filter((p) => p.ready).length;
    patch($('players'), `<span class="kick">PLAYERS · ${v.players.length} OF ${v.maxPlayers}${v.players.length ? ` · ${ready} READY` : ''}</span>
      ${v.players.map((p) => playerRow(p, v, { remove: host && p.kind === 'guest' })).join('') || '<div class="mn-row"><span class="lab dim">Nobody has joined yet.</span></div>'}`);
    patch($('host'), host
      ? `<button type="button" class="btn big gold" data-act="start" ${v.canStart ? '' : 'disabled'}>Start the night</button>
         <p class="mn-why" data-testid="start-why">${v.canStart ? 'Or wait: it starts by itself when everyone has all their picks.' : 'Needs 2 different films. Starts by itself when everyone has picked.'}</p>
         <div class="mn-two"><button type="button" class="btn" data-act="invite" aria-haspopup="dialog">Invite a guest</button>
         <button type="button" class="btn" data-act="end">End the night</button></div>`
      : me
        ? '<p class="mn-why">The host starts the night. It also starts by itself when everyone has all their picks.</p>'
        : '');
  };

  const openSettings = () => {
    if (!nv || settings) return;
    const prev = document.activeElement as HTMLElement | null;
    const scrim = el('div', 'mn-scrim');
    scrim.dataset.testid = 'night-settings-sheet';
    scrim.innerHTML = `<div class="mn-sheet" role="dialog" aria-modal="true" aria-label="Tonight’s settings">
      <div class="mn-sheet-h"><h2 class="kick">TONIGHT’S SETTINGS</h2><button type="button" class="btn" data-close>Done</button></div>
      <div class="mn-sheet-b mn-settings"></div></div>`;
    const body = scrim.querySelector<HTMLElement>('.mn-settings')!;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.mn-scrim[data-testid=night-sheet], .menu')) close();
    };
    const close = () => {
      scrim.remove();
      document.removeEventListener('keydown', key);
      settings = null;
      prev?.focus();
    };
    scrim.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t === scrim || t.closest('[data-close]')) return close();
      act(t);
    });
    document.addEventListener('keydown', key);
    settings = { scrim, body, close };
    patch(body, settingsHtml(nv));
    document.body.append(scrim);
    scrim.querySelector<HTMLElement>('[data-close]')?.focus();
  };

  const act = (t: HTMLElement) => {
    const b = t.closest<HTMLButtonElement>('button[data-act],button[data-rating]');
    if (!b || !nv) return;
    if (b.dataset.rating !== undefined) return void run({ type: 'night2.host.filters', filters: { maxRating: (b.dataset.rating || null) as NightMaxRating | null } });
    const v = nv;
    switch (b.dataset.act) {
      case 'join':
        return void join(page, b);
      case 'settings':
        return openSettings();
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
  };
  page.addEventListener('click', (e) => act(e.target as HTMLElement));
  return { kind: 'lobby', el: page, update, dispose: () => settings?.close() };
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
