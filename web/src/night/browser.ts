// #/night/pick: the film browser. Films that fit tonight (night2.films, 60 at a time, search by title), Pick / Picked
// on each card, and a tray with the picks as removable chips. A theme or filter change reloads the list (the server
// takes back picks that no longer fit; the view's toast says so).
import { debounce, el, esc } from '../dom';
import { icons } from '../icons';
import { quiet } from '../remote';
import { href } from '../router';
import type { NightFilmsReply, NightFilmView, NightView } from '../types';
import { nightSend, patch, type Screen } from './core';
import { request } from '../ws';
import { art, minutes, nightError, themeName } from './parts';

const PAGE = 60;

export function browserScreen(): Screen {
  const page = el('div', 'mn-screen mn-browse');
  page.dataset.screen = 'browse';
  page.innerHTML = `<div class="mn-head" data-s="head"></div>
    <label class="sbox"><span class="sr">Search tonight’s films</span>${icons.search}<input type="search" data-p="q" placeholder="Search tonight’s films" autocomplete="off"></label>
    <div class="mn-grid" data-s="grid" aria-live="polite"></div>
    <div data-s="more"></div>
    <p class="quiet" data-p="msg" role="status"></p>
    <div class="mn-tray" data-s="tray" data-testid="night-tray"></div>`;
  const $ = (k: string) => page.querySelector<HTMLElement>(`[data-s=${k}]`)!;
  const msg = page.querySelector<HTMLElement>('[data-p=msg]')!;
  const input = page.querySelector<HTMLInputElement>('[data-p=q]')!;
  let nv: NightView | null = null;
  let films: NightFilmView[] = [];
  let total = 0;
  let query = '';
  let fitSig = '';
  let seq = 0;

  /** Picks / take-backs sent but not answered yet (shown at once; the view or an error settles them). */
  const pending = new Map<string, { on: boolean; n: number }>();
  let pendingSeq = 0;
  const myPicks = (): NightFilmView[] => {
    let mine = nv?.me?.picks ?? [];
    for (const [id, p] of pending) {
      const f = films.find((x) => x.id === id) ?? mine.find((x) => x.id === id);
      mine = p.on ? (mine.some((x) => x.id === id) || !f ? mine : [...mine, f]) : mine.filter((x) => x.id !== id);
    }
    return mine;
  };
  const picked = () => new Set(myPicks().map((p) => p.id));
  const full = () => myPicks().length >= (nv?.picksEach ?? 0);
  /** Cards by film id: made once, then only their state changes (a view used to rebuild the grid, posters too). */
  const cards = new Map<string, HTMLElement>();
  let gridKey: unknown[] = [];

  const card = (f: NightFilmView, on: boolean, off: boolean) => `<div class="mn-film${on ? ' picked' : ''}" data-film="${esc(f.id)}">
      <span class="art p23">${art(f, 240)}</span><span class="ct">${esc(f.title)}</span><span class="cm">${esc([f.year ?? '', minutes(f.runtimeMin)].filter(Boolean).join(' · '))}</span>
      <button type="button" class="mn-pick" data-pickfilm="${esc(f.id)}" aria-pressed="${on}" ${off ? 'disabled' : ''} aria-label="${on ? `Picked: ${esc(f.title)}. Tap to take it out` : `Pick ${esc(f.title)}`}">${on ? 'Picked' : 'Pick'}</button></div>`;

  const cardOf = (f: NightFilmView) => {
    let c = cards.get(f.id);
    if (!c) {
      const t = document.createElement('template');
      t.innerHTML = card(f, false, false).trim();
      c = t.content.firstElementChild as HTMLElement;
      cards.set(f.id, c);
    }
    return c;
  };
  const setCard = (c: HTMLElement, f: NightFilmView, on: boolean, off: boolean) => {
    const b = c.querySelector<HTMLButtonElement>('[data-pickfilm]')!;
    if (b.getAttribute('aria-pressed') !== String(on)) {
      c.classList.toggle('picked', on);
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', on ? `Picked: ${f.title}. Tap to take it out` : `Pick ${f.title}`);
      b.textContent = on ? 'Picked' : 'Pick';
    }
    if (b.disabled !== off) b.disabled = off;
  };

  const renderGrid = () => {
    const p = picked();
    const isFull = full();
    const grid = $('grid') as HTMLElement & { _h?: string };
    const key = [films, query];
    if (key.some((k, i) => k !== gridKey[i])) {
      gridKey = key;
      if (films.length) {
        grid._h = undefined;
        grid.replaceChildren(...films.map(cardOf));
      } else {
        patch(grid, `<p class="dim" style="grid-column:1/-1">${query ? 'No film that fits tonight matches that.' : 'Loading tonight’s films…'}</p>`);
      }
    }
    for (const f of films) setCard(cards.get(f.id)!, f, p.has(f.id), !p.has(f.id) && isFull);
    patch($('more'), films.length < total ? `<button type="button" class="btn" data-act="more" style="width:100%">Show more films</button>` : '');
  };

  const renderTray = () => {
    if (!nv?.me) return;
    const picks = myPicks();
    const left = Math.max(0, nv.picksEach - picks.length);
    patch($('tray'), `<div class="mn-tray-h"><span class="kick">YOUR PICKS · ${picks.length} OF ${nv.picksEach}</span><a class="btn ${left ? '' : 'gold'}" href="${href('night')}" data-testid="night-done">${left ? 'Back to the lobby' : 'Done'}</a></div>
      <div class="mn-chips">${picks.map((f) => `<button type="button" class="mn-chip" data-unpick="${esc(f.id)}" aria-label="Take out ${esc(f.title)}"><span>${esc(f.title)}</span><b aria-hidden="true">×</b></button>`).join('')}${left ? `<span class="mn-chip empty">${left === 1 ? 'Pick 1 more' : `Pick ${left} more`}</span>` : ''}</div>`);
  };

  const load = async (more = false) => {
    const my = ++seq;
    const r = await request({ type: 'night2.films', query: query || undefined, start: more ? films.length : 0, limit: PAGE });
    if (my !== seq) return;
    if (!r.ok) {
      films = more ? films : [];
      total = films.length;
      renderGrid();
      return quiet(msg, nightError(r.code, r.error));
    }
    const d = r.data as NightFilmsReply;
    films = more ? [...films, ...d.films] : d.films;
    total = d.total;
    renderGrid();
    renderHead();
  };

  const renderHead = () => {
    if (!nv) return;
    patch($('head'), `<span class="kick ink">MOVIE NIGHT · ${esc(themeName(nv.theme).toUpperCase())}</span>
      <h2>Pick ${nv.picksEach === 1 ? '1 film' : `${nv.picksEach} films`}</h2>
      <p class="sub">${total ? `${total === 1 ? '1 film fits' : `${total} films fit`} tonight${query ? ' with that search' : ''}.` : 'Films that fit tonight’s theme and the host’s settings.'} Nobody sees your picks until the reveal.</p>`);
  };

  const search = debounce(() => {
    query = input.value.trim();
    void load();
  }, 250);
  input.addEventListener('input', search);

  page.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const pick = t.closest<HTMLButtonElement>('[data-pickfilm]');
    const un = t.closest<HTMLButtonElement>('[data-unpick]');
    if (t.closest('[data-act=more]')) return void load(true);
    if (!pick && !un) return;
    const id = (pick?.dataset.pickfilm ?? un?.dataset.unpick)!;
    const take = !!un || pick?.getAttribute('aria-pressed') === 'true';
    // Picked / taken out at once; the server's view follows (or an error puts it back).
    const n = ++pendingSeq;
    pending.set(id, { on: !take, n });
    renderGrid();
    renderTray();
    const err = await nightSend({ type: take ? 'night2.unpick' : 'night2.pick', filmId: id });
    if (pending.get(id)?.n === n) pending.delete(id);
    renderGrid();
    renderTray();
    if (err) quiet(msg, err);
  });

  return {
    kind: 'browse',
    el: page,
    update(v) {
      nv = v;
      const sig = JSON.stringify([v.theme.id, v.filters]);
      if (sig !== fitSig) {
        fitSig = sig;
        void load();
      }
      renderHead();
      renderGrid();
      renderTray();
    },
    dispose() {
      search.cancel();
    },
  };
}
