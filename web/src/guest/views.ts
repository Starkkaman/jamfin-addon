// Guest page screens: name entry, lobby (picks from tonight's films), bracket / picks reveal, match (vote), result,
// champion, "over". Simple guest views on the house tokens; once the movie night screens (web/src/views/night*)
// settle, their match / bracket components could replace these. No inline styles (CSP style-src 'self').
import { el, esc } from '../dom';
import type { NightFilmView, NightView } from '../../../server/src/guest/protocol.js';
import type { GuestActions } from './main';

export interface GuestState {
  status: 'connecting' | 'name' | 'joined' | 'ended';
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

function poster(st: GuestState, f: NightFilmView): HTMLElement {
  const box = el('span', 'art p23');
  const img = el('img');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = st.art(f.id);
  img.addEventListener('error', () => img.replaceWith(el('span', 'noart', esc(f.title))));
  box.append(img);
  return box;
}

function filmById(st: GuestState, id: string | null | undefined): NightFilmView | null {
  if (!id) return null;
  const v = st.view;
  return (
    st.films.find((f) => f.id === id) ??
    v?.entries.find((e) => e.film.id === id)?.film ??
    v?.me?.picks.find((f) => f.id === id) ??
    (v?.champion?.film.id === id ? v.champion.film : null) ?? { id, title: 'A film', year: null, runtimeMin: null, officialRating: null, communityScore: null, genres: [], overview: null }
  );
}

function countdownText(st: GuestState): string {
  const c = st.view?.countdown;
  if (!c || st.view?.paused) return st.view?.paused ? 'Paused by the host' : '';
  // Before the shown count starts (waitMs) it stays at its full length.
  const left = Math.max(0, c.leftMs - (performance.now() - st.viewAt));
  const s = Math.ceil(Math.min(left, c.ms) / 1000);
  const label = c.kind === 'results' ? 'Results in' : c.kind === 'coin' ? 'Tied! Coin flip in' : c.kind === 'next' ? 'Next matchup in' : 'Voting opens in';
  return `${label} ${s}`;
}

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

function players(v: NightView): HTMLElement {
  const box = el('div', 'g-players');
  for (const p of v.players) {
    const chip = el('span', `g-player${p.away ? ' away' : ''}${p.ready ? ' ready' : ''}`);
    chip.append(el('span', '', esc(p.name) + (p.host ? ' · host' : '')));
    if (v.phase === 'lobby') chip.append(el('span', 'n', `${p.picks}/${v.picksEach}`));
    else if (v.phase === 'match' && p.voted) chip.append(el('span', 'n', 'voted'));
    box.append(chip);
  }
  return box;
}

function lobbySkeleton(act: GuestActions): HTMLElement {
  const b = el('section', 'g-body');
  const head = el('div');
  const notice = el('div');
  const tray = el('div', 'g-tray');
  const who = el('div');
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
  b.append(head, notice, tray, err, el('h3', 'kick', 'Players'), who, el('h3', 'kick', 'Tonight’s films'), sbox, grid);
  parts = { head, notice, tray, who, grid, err };
  return b;
}

function fillLobby(st: GuestState, act: GuestActions) {
  const v = st.view!;
  const mine = v.me?.picks ?? [];
  const left = Math.max(0, v.picksEach - mine.length);
  parts.head!.replaceChildren(
    el('h2', 'g-h', left ? `Pick ${left} more film${left === 1 ? '' : 's'}` : 'Your picks are in'),
    el('p', 'g-p', left ? 'Your picks stay secret until the reveal.' : 'Waiting for the others and the host to start.'),
  );
  parts.notice!.replaceChildren(
    ...(v.me?.dropped.length ? [el('p', 'g-note warn', `No longer fits tonight: ${esc(v.me.dropped.map((f) => f.title).join(', '))}. Pick again.`)] : []),
  );
  parts.tray!.replaceChildren(
    ...mine.map((f) => {
      const b = el('button', 'chipbtn', `${esc(f.title)} ✕`);
      b.type = 'button';
      b.setAttribute('aria-label', `Take back ${f.title}`);
      b.addEventListener('click', () => void act.pick(f, true));
      return b;
    }),
  );
  parts.err!.textContent = st.error;
  parts.who!.replaceChildren(players(v));
  const q = st.query.trim().toLowerCase();
  const films = q ? st.films.filter((f) => f.title.toLowerCase().includes(q)) : st.films;
  parts.grid!.replaceChildren(
    ...(films.length
      ? films.map((f) => {
          const picked = mine.some((p) => p.id === f.id);
          const card = el('button', 'g-film');
          card.type = 'button';
          card.setAttribute('aria-pressed', String(picked));
          card.disabled = !picked && left === 0;
          card.dataset.film = f.id;
          const art = poster(st, f);
          if (picked) art.append(el('span', 'tick', '✓'));
          card.append(art, el('span', 'ct', esc(f.title)), el('span', 'cm', esc(meta(f))));
          card.addEventListener('click', () => void act.pick(f, picked));
          return card;
        })
      : [el('p', 'g-p', st.films.length ? 'No film matches.' : 'Loading tonight’s films…')]),
  );
}

function side(st: GuestState, act: GuestActions, id: string, i: 0 | 1, opts: { vote: boolean; win?: boolean; count?: number }): HTMLElement {
  const f = filmById(st, id)!;
  const box = el('div', `g-side${opts.win ? ' win' : ''}`);
  box.append(poster(st, f), el('span', 'ct', esc(f.title)), el('span', 'cm', esc(meta(f))));
  if (opts.count !== undefined) box.append(el('span', 'g-count', `${opts.count} vote${opts.count === 1 ? '' : 's'}`));
  if (opts.vote) {
    const b = el('button', 'btn big', `Vote ${i === 0 ? 'A' : 'B'}`);
    b.type = 'button';
    b.dataset.side = String(i);
    b.setAttribute('aria-pressed', String(st.view?.me?.vote === i));
    b.addEventListener('click', () => void act.vote(i));
    box.append(b);
  }
  return box;
}

function matchScreen(st: GuestState, act: GuestActions): HTMLElement {
  const v = st.view!;
  const m = v.match!;
  const b = el('section', 'g-body');
  const voting = v.phase === 'match' || v.phase === 'countdown';
  b.append(
    el('p', 'kick', esc(`${m.round} · Match ${m.no} of ${m.of}${m.sudden ? ' · Revote' : ''}`)),
    el('h2', 'g-h', v.phase === 'tie' ? 'Tied!' : 'Which one tonight?'),
  );
  const vs = el('div', 'g-vs');
  vs.append(side(st, act, m.a, 0, { vote: voting }), side(st, act, m.b, 1, { vote: voting }));
  const cd = el('p', 'g-count g-countdown', esc(countdownText(st)));
  const err = el('p', 'g-err', esc(st.error));
  b.append(vs, el('p', 'g-count', `${m.voted} of ${m.voters} voted`), cd, err);
  return b;
}

function resultScreen(st: GuestState, act: GuestActions): HTMLElement {
  const v = st.view!;
  const last = v.last!;
  const b = el('section', 'g-body');
  const winner = filmById(st, last.winner)!;
  b.append(
    el('p', 'kick', last.how === 'coin' ? 'Coin flip' : 'Result'),
    el('h2', 'g-h', `${esc(winner.title)} goes through`),
  );
  const [a, bb] = v.match ? [v.match.a, v.match.b] : [last.winner, last.loser];
  const vs = el('div', 'g-vs');
  vs.append(
    side(st, act, a, 0, { vote: false, win: a === last.winner, count: last.votes[0] }),
    side(st, act, bb, 1, { vote: false, win: bb === last.winner, count: last.votes[1] }),
  );
  b.append(vs, el('p', 'g-count g-countdown', esc(countdownText(st))));
  return b;
}

function bracketScreen(st: GuestState, act: GuestActions): HTMLElement {
  const v = st.view!;
  const b = el('section', 'g-body');
  if (v.introMs > 0 || !v.match) {
    b.append(el('h2', 'g-h', 'The picks'));
    const grid = el('div', 'g-entries');
    for (const e of v.entries) {
      const card = el('div', 'card');
      card.append(poster(st, e.film), el('span', 'ct', esc(e.film.title)), el('span', 'cm', esc(e.pickedBy.map((p) => p.name).join(', '))));
      grid.append(card);
    }
    b.append(grid);
  }
  if (v.match) {
    b.append(el('p', 'kick', esc(`Up next · ${v.match.round}`)));
    const vs = el('div', 'g-vs');
    vs.append(side(st, act, v.match.a, 0, { vote: false }), side(st, act, v.match.b, 1, { vote: false }));
    b.append(vs);
  }
  b.append(el('p', 'g-count g-countdown', esc(countdownText(st))));
  return b;
}

function championScreen(st: GuestState): HTMLElement {
  const v = st.view!;
  const b = el('section', 'g-body g-champ');
  const f = v.champion?.film ?? filmById(st, v.last?.winner);
  b.append(el('p', 'kick', 'Tonight’s film'));
  if (f) b.append(poster(st, f), el('h2', 'g-big', esc(f.title)), el('p', 'g-p', esc(meta(f))));
  if (v.champion?.pickedBy.length) b.append(el('p', 'g-p', `Picked by ${esc(v.champion.pickedBy.map((p) => p.name).join(', '))}`));
  b.append(el('p', 'g-p', 'Enjoy the film!'));
  return b;
}

export function render(root: HTMLElement, st: GuestState, act: GuestActions) {
  const v = st.view;
  const key =
    st.status !== 'joined'
      ? st.status
      : !v
        ? 'wait'
        : v.phase === 'lobby'
          ? 'lobby'
          : `${v.phase}:${v.v}`;
  if (key === screen && body) {
    // Same screen: update in place (keeps focus in the name box / search field).
    if (key === 'name') parts.err!.textContent = st.error;
    else if (key === 'lobby') fillLobby(st, act);
    else {
      for (const n of body.querySelectorAll('.g-countdown')) n.textContent = countdownText(st);
      for (const n of body.querySelectorAll('.g-err')) n.textContent = st.error;
    }
    return;
  }
  screen = key;
  parts = {};
  switch (st.status) {
    case 'connecting':
      body = message('Connecting…', 'Getting tonight’s movie night.');
      break;
    case 'ended':
      body = message('This movie night is over', 'The link has ended. Ask the host for a new one if the night is still on.');
      break;
    case 'name':
      body = nameForm(st, act);
      break;
    default:
      if (!v) body = message('Joining…', 'Taking your seat.');
      else if (v.phase === 'lobby') {
        body = lobbySkeleton(act);
        fillLobby(st, act);
      } else if (v.phase === 'champion') body = championScreen(st);
      else if (v.phase === 'reveal' && v.last) body = resultScreen(st, act);
      else if ((v.phase === 'match' || v.phase === 'countdown' || v.phase === 'tie') && v.match) body = matchScreen(st, act);
      else body = bracketScreen(st, act);
  }
  root.replaceChildren(top(st), body);
}
