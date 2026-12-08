// Movie night guest page (web/guest.html), served by the guest listener at /j/<token> outside HA ingress.
// One websocket at /j/<token>/ws: guest.hello → name entry (or the seat back after a reload) → the engine's own
// `night2` views. Guests pick, vote and see the champion; there is no Play on the TV here.
import '../app.css';
import '../night.css';
import './guest.css';
import { setClock, setNightHost, tick } from '../night/core';
import { initTheme } from '../theme';
import type { GuestPageMessage, GuestServerMessage, NightFilmView, NightView } from '../../../server/src/guest/protocol.js';
import { render, type GuestState } from './views';

const token = /^\/j\/([A-Za-z0-9_-]{43})$/.exec(location.pathname)?.[1] ?? '';
const HEARTBEAT_MS = 15_000;
/** Films per guest.films page: the grid asks for the next page as it scrolls (tonight can be ~900 films). */
const FILMS_PAGE = 60;
/** The grid's poster width (3 columns on a phone ≈ 120 css px at 2x); the game screens ask their own sizes. */
export const GRID_ART_W = 240;

const state: GuestState = {
  status: token ? 'connecting' : 'ended',
  name: null,
  view: null,
  viewAt: 0,
  films: [],
  total: 0,
  filmsLoading: false,
  pending: new Map(),
  error: '',
  query: '',
  art: (id: string, w = 360) => `/j/${token}/art/${encodeURIComponent(id)}.jpg?w=${w}`,
};

let ws: WebSocket | null = null;
let seq = 0;
let retry = 0;
const pending = new Map<number, (r: Extract<GuestServerMessage, { type: 'result' }>) => void>();

const ERRORS: Record<string, string> = {
  name: 'Type a name (up to 20 characters).',
  name_taken: 'Someone already has that name. Try another.',
  full: 'This movie night is full.',
  joins: 'This movie night takes no more players.',
  not_now: 'The game has already started.',
  no_night: 'This movie night is over.',
  rate_limited: 'Too many tries. Wait a minute and try again.',
  cookies: 'Your browser blocked this page’s cookie. Allow cookies for this site and reload.',
  picks_full: 'You have all your picks. Take one back first.',
  unfit: 'That film doesn’t fit tonight any more.',
  gone: 'The host took you out of the game.',
};
export const errorText = (code: string) => ERRORS[code] ?? 'Something went wrong. Try again.';

function send(msg: GuestPageMessage): Promise<Extract<GuestServerMessage, { type: 'result' }>> {
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return resolve({ type: 'result', id: 0, ok: false, code: 'offline' });
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ ...msg, id }));
  });
}

let filmSeq = 0;
/** Tonight's films, a page at a time: `more` = the next page (the grid scrolled near its end), else from the top. */
async function loadFilms(more = false) {
  if (more && (state.filmsLoading || state.films.length >= state.total)) return;
  const my = ++filmSeq;
  state.filmsLoading = true;
  const r = await send({ type: 'guest.films', ...(state.query ? { query: state.query } : {}), start: more ? state.films.length : 0, limit: FILMS_PAGE });
  if (my !== filmSeq) return;
  state.filmsLoading = false;
  if (r.ok) {
    const d = r.data as { films?: NightFilmView[]; total?: number };
    state.films = more ? [...state.films, ...(d.films ?? [])] : (d.films ?? []).slice();
    state.total = d.total ?? state.films.length;
  }
  update();
}
let searchTimer: ReturnType<typeof setTimeout> | undefined;

function onMessage(m: GuestServerMessage) {
  switch (m.type) {
    case 'result':
      pending.get(Number(m.id))?.(m);
      pending.delete(Number(m.id));
      return;
    case 'guest.hello':
      state.status = m.name ? 'joined' : 'name';
      state.name = m.name;
      break;
    case 'guest.joined':
      state.status = 'joined';
      state.name = m.name;
      state.error = '';
      void loadFilms();
      break;
    case 'guest.ended':
      state.status = 'ended';
      break;
    case 'guest.out':
      state.status = 'out';
      state.name = null;
      break;
    case 'night2': {
      const before = state.view;
      state.view = m.view;
      state.viewAt = performance.now();
      setClock(m.view);
      // The theme or filters changed: the film list may have too.
      if (before && (before.theme.id !== m.view.theme.id || JSON.stringify(before.filters) !== JSON.stringify(m.view.filters))) void loadFilms();
      break;
    }
    default:
      return;
  }
  update();
}

function connect() {
  if (!token || state.status === 'ended') return update();
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/j/${token}/ws`);
  ws = sock;
  sock.onopen = () => {
    retry = 0;
  };
  sock.onmessage = (e) => {
    try {
      onMessage(JSON.parse(String(e.data)) as GuestServerMessage);
    } catch {
      /* ignore a bad frame */
    }
  };
  sock.onclose = (e) => {
    for (const r of pending.values()) r({ type: 'result', id: 0, ok: false, code: 'offline' });
    pending.clear();
    if (ws !== sock) return;
    ws = null;
    // 4000 = the night ended; 404 / 410 on the upgrade show up as 1006 before open: the page itself was served, so retry.
    if (state.status === 'out') return update();
    if (e.code === 4000 || state.status === 'ended') {
      state.status = 'ended';
      return update();
    }
    if (state.status !== 'name') state.status = 'connecting';
    update();
    retry = Math.min(retry + 1, 6);
    setTimeout(connect, 500 * 2 ** retry);
  };
}

const actions = {
  async join(name: string) {
    state.error = '';
    const r = await send({ type: 'guest.join', name });
    if (!r.ok) state.error = errorText(r.code);
    update();
  },
  async pick(film: NightFilmView, picked: boolean) {
    // Shown at once (the card, the tray, the count); the server's view or an error settles it.
    state.pending.set(film.id, { film, on: !picked });
    update();
    const r = await send(picked ? { type: 'night2.unpick', filmId: film.id } : { type: 'night2.pick', filmId: film.id });
    state.pending.delete(film.id);
    state.error = r.ok ? '' : errorText(r.code);
    update();
  },
  async vote(side: 0 | 1) {
    const r = await send({ type: 'night2.vote', side });
    state.error = r.ok ? '' : errorText(r.code);
    update();
  },
  search(q: string) {
    state.query = q;
    update();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void loadFilms(), 250);
  },
  more() {
    void loadFilms(true);
  },
};
export type GuestActions = typeof actions;

const root = document.getElementById('guest')!;
function update() {
  render(root, state, actions);
}

setInterval(() => {
  if (state.status === 'joined') void send({ type: 'night2.heartbeat' });
}, HEARTBEAT_MS);
// Countdowns tick locally between views.
setInterval(() => {
  if (state.view?.countdown) tick(root);
}, 200);

// The game screens (web/src/night/game.ts) talk through this seam: no trailers, no Play on the TV, no Jellyfin.
setNightHost({
  request: (msg) => send(msg as GuestPageMessage),
  poster: (id, w) => state.art(id, w),
  trailer: null,
  champion: null,
  myName: () => state.name ?? '',
  apply: (view) => {
    if (state.view && view.v < state.view.v) return;
    state.view = view;
    setClock(view);
    update();
  },
});

initTheme();
update();
connect();

export type { NightView };
