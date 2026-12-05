// Media browser (#/browse/:viewId?q=&sort=&order=&filters=&genre=&decade=&letter=): library tabs, search (debounced
// 300 ms, /search), sort menu, filter chips (Unwatched, 4K, HDR, Genre ▾, Decade ▾), result count, a poster grid with
// infinite scroll paging, and the A–Z rail (letters from /letters; tap = letter filter, tap again = clear; drag
// across the rail scrubs). Everything lives in the URL so Back steps through filter changes.
import { api } from '../api';
import { errorState, loading, posterCard } from '../components';
import { debounce, el, esc, frag } from '../dom';
import { icons } from '../icons';
import { menu } from '../menu';
import { go, href, type Route, type View } from '../router';
import { setTitle } from '../shell';
import type { LibraryItem, LibraryView } from '../types';

/** Page size (the UI tests shrink it with `?pagesize=` in the page URL to exercise paging on the small Demo Library). */
const PAGE = Math.min(200, Math.max(6, Number(new URLSearchParams(location.search).get('pagesize')) || 60));
export const SORTS: { value: string; label: string; short: string }[] = [
  { value: 'name', label: 'A–Z', short: 'A–Z' },
  { value: 'added', label: 'Recently added', short: 'RECENTLY ADDED' },
  { value: 'year', label: 'Year', short: 'YEAR' },
  { value: 'rating', label: 'Rating', short: 'RATING' },
  { value: 'runtime', label: 'Runtime', short: 'RUNTIME' },
];
/** The server's default order per sort. */
const DEFAULT_ORDER: Record<string, 'asc' | 'desc'> = { name: 'asc', added: 'desc', year: 'desc', rating: 'desc', runtime: 'asc' };
// The library API has no genre list yet: the common Jellyfin (TMDB) genres.
export const GENRES = ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Science Fiction', 'Thriller', 'War', 'Western'];
const DECADES = Array.from({ length: 11 }, (_, i) => String(2020 - i * 10));
const RAIL = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const TOGGLES = [
  { value: 'unwatched', label: 'Unwatched' },
  { value: '4k', label: '4K' },
  { value: 'hdr', label: 'HDR' },
];

interface State {
  q: string;
  sort: string;
  order: 'asc' | 'desc';
  filters: string[];
  genre: string;
  decade: string;
  letter: string;
}

function readState(query: URLSearchParams): State {
  const sort = SORTS.some((s) => s.value === query.get('sort')) ? query.get('sort')! : 'name';
  const o = query.get('order');
  return {
    q: query.get('q') ?? '',
    sort,
    order: o === 'asc' || o === 'desc' ? o : DEFAULT_ORDER[sort]!,
    filters: (query.get('filters') ?? '').split(',').filter((f) => TOGGLES.some((t) => t.value === f)),
    genre: query.get('genre') ?? '',
    decade: /^\d{4}$/.test(query.get('decade') ?? '') ? query.get('decade')! : '',
    letter: /^[A-Z#]$/.test(query.get('letter') ?? '') ? query.get('letter')! : '',
  };
}

function stateQuery(s: State): Record<string, string> {
  return {
    q: s.q.trim(),
    sort: s.sort === 'name' ? '' : s.sort,
    order: s.order === DEFAULT_ORDER[s.sort] ? '' : s.order,
    filters: s.filters.join(','),
    genre: s.genre,
    decade: s.decade,
    letter: s.letter,
  };
}

export function browseView(r: Route): View {
  let viewId = r.arg;
  let st = readState(r.query);
  let views: LibraryView[] = [];
  let lib: LibraryView | undefined;
  let gen = 0;
  let next = 0;
  let total = 0;
  let loadingPage = false;
  let done = false;

  const root = el('div', 'browse');
  const tabs = el('div', 'tabs');
  tabs.setAttribute('role', 'tablist');
  const sbox = frag(`<label class="sbox">${icons.search}<span class="sr">Search this library</span>
    <input type="search" placeholder="Search" autocomplete="off" enterkeyhint="search" data-testid="browse-q"></label>`);
  const input = sbox.querySelector('input')!;
  const tools = el('div', 'tools');
  const count = el('p', 'kick count');
  count.setAttribute('aria-live', 'polite');
  count.dataset.testid = 'count';
  const body = el('div', 'gridwrap');
  const grid = el('div', 'grid');
  grid.dataset.testid = 'grid';
  const rail = el('div', 'az');
  rail.setAttribute('role', 'group');
  rail.setAttribute('aria-label', 'Jump to letter');
  const sentinel = el('div', 'sentinel');
  const status = el('div', 'gstatus');
  body.append(grid, rail);
  root.append(tabs, sbox, tools, count, body, status, sentinel);

  const push = (s: State, replace = false) => go(href('browse', viewId, stateQuery(s)), replace);

  // --- search: debounced, replaces the history entry while typing
  const typed = debounce(() => push({ ...st, q: input.value, letter: '' }, true), 300);
  input.addEventListener('input', typed);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      typed.cancel();
      push({ ...st, q: input.value, letter: '' }, true);
    }
  });

  function renderTabs() {
    tabs.replaceChildren(
      ...views.map((v) => {
        const a = frag(`<a role="tab" href="${href('browse', v.id)}" aria-selected="${v.id === viewId}">${esc(v.name)}</a>`);
        return a;
      }),
    );
  }

  function renderTools() {
    const sort = SORTS.find((s) => s.value === st.sort)!;
    const arrow = st.order === DEFAULT_ORDER[st.sort] ? '' : st.order === 'asc' ? ' ↑' : ' ↓';
    const sortBtn = frag(`<button type="button" class="chipbtn tool" aria-haspopup="menu" aria-expanded="false" data-testid="sort">${icons.sort}<span>${esc(sort.label)}${arrow}</span></button>`);
    sortBtn.onclick = () =>
      menu(
        sortBtn,
        [
          { title: 'SORT BY', options: SORTS.map((s) => ({ label: s.label, value: `s:${s.value}`, on: s.value === st.sort })) },
          {
            title: 'ORDER',
            options: [
              { label: st.sort === 'name' ? 'A to Z' : 'Ascending', value: 'o:asc', on: st.order === 'asc' },
              { label: st.sort === 'name' ? 'Z to A' : 'Descending', value: 'o:desc', on: st.order === 'desc' },
            ],
          },
        ],
        (v) => {
          if (v.startsWith('s:')) {
            const s = v.slice(2);
            push({ ...st, sort: s, order: DEFAULT_ORDER[s]!, letter: s === 'name' ? st.letter : '' });
          } else push({ ...st, order: v.slice(2) as 'asc' | 'desc' });
        },
      );
    const chips = TOGGLES.map((t) => {
      const on = st.filters.includes(t.value);
      const b = frag(`<button type="button" class="chipbtn" aria-pressed="${on}" data-filter="${t.value}">${t.label}</button>`);
      b.onclick = () => push({ ...st, filters: on ? st.filters.filter((f) => f !== t.value) : [...st.filters, t.value] });
      return b;
    });
    const dd = (key: 'genre' | 'decade', label: string, values: { label: string; value: string }[]) => {
      const cur = st[key];
      const curLabel = values.find((v) => v.value === cur)?.label;
      const b = frag(`<button type="button" class="chipbtn" aria-pressed="${!!cur}" aria-haspopup="menu" aria-expanded="false" data-menu="${key}">${esc(curLabel ?? label)} ${icons.caret}</button>`);
      b.onclick = () => menu(b, [{ title: label.toUpperCase(), options: [{ label: 'Any', value: '', on: !cur }, ...values.map((v) => ({ ...v, on: v.value === cur }))] }], (v) => push({ ...st, [key]: v }));
      return b;
    };
    tools.replaceChildren(
      sortBtn,
      ...chips,
      dd('genre', 'Genre', GENRES.map((g) => ({ label: g, value: g }))),
      dd('decade', 'Decade', DECADES.map((d) => ({ label: `${d}s`, value: d }))),
    );
    // Search results come from /search: sorting and filters don't apply there.
    tools.classList.toggle('muted', !!st.q.trim());
  }

  function countLine() {
    const name = (lib?.name ?? 'Library').toUpperCase();
    if (st.q.trim()) return `${name} · ${total} ${total === 1 ? 'RESULT' : 'RESULTS'} FOR “${st.q.trim().toUpperCase()}”`;
    const filtered = st.filters.length || st.genre || st.decade || st.letter;
    const n = filtered && lib?.count != null ? `${total} OF ${lib.count}` : String(total);
    const parts = [name, n, SORTS.find((s) => s.value === st.sort)!.short];
    if (st.letter) parts.push(`LETTER ${st.letter}`);
    return parts.join(' · ');
  }

  function params(extra: Record<string, string | number> = {}) {
    return { parent: viewId, sort: st.sort, order: st.order, filters: st.filters.join(','), genre: st.genre, decade: st.decade, letter: st.letter, ...extra };
  }

  async function renderRail(my: number) {
    const set = (have: Set<string> | null) => {
      if (my !== gen) return;
      rail.replaceChildren(
        ...RAIL.map((l) => {
          const b = el('button', 'azl', l);
          b.type = 'button';
          b.dataset.letter = l;
          b.disabled = !!have && !have.has(l) && st.letter !== l;
          b.setAttribute('aria-pressed', String(st.letter === l));
          b.setAttribute('aria-label', l === '#' ? 'Numbers and symbols' : `Letter ${l}`);
          return b;
        }),
      );
    };
    rail.hidden = !!st.q.trim();
    if (rail.hidden) return;
    set(null);
    try {
      const { letter: _l, ...p } = params();
      const res = await api.letters(p);
      set(new Set(res.letters));
    } catch {
      /* keep every letter enabled */
    }
  }

  function pickLetter(l: string) {
    if (st.letter === l) push({ ...st, letter: '' });
    else push({ ...st, letter: l, sort: 'name', order: 'asc' });
  }
  rail.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.azl');
    if (b && !b.disabled) pickLetter(b.dataset.letter!);
  });
  // Drag across the rail: the letter under the finger is picked on release.
  let scrub: string | null = null;
  rail.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' || !e.buttons) return;
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLButtonElement>('.azl');
    if (t && !t.disabled) {
      scrub = t.dataset.letter!;
      for (const b of rail.querySelectorAll<HTMLElement>('.azl')) b.classList.toggle('scrub', b === t);
    }
  });
  rail.addEventListener('pointerup', () => {
    if (scrub) {
      const l = scrub;
      scrub = null;
      if (l !== st.letter) pickLetter(l);
    }
  });

  async function loadPage(my: number) {
    if (loadingPage || done) return;
    loadingPage = true;
    status.replaceChildren(next === 0 ? loading() : el('p', 'kick', 'LOADING…'));
    try {
      let items: LibraryItem[];
      if (st.q.trim()) {
        const types = lib?.kind === 'movies' ? 'films' : lib?.kind === 'tvshows' ? 'shows' : 'films,shows';
        const res = await api.search(st.q.trim(), types);
        items = [...res.films, ...res.shows];
        total = items.length;
        done = true;
      } else {
        const res = await api.items(params({ start: next, limit: PAGE }));
        items = res.items;
        total = res.total;
        next = res.start + res.items.length;
        done = next >= res.total || !res.items.length;
      }
      if (my !== gen) return;
      grid.append(...items.map((it) => posterCard(it)));
      count.textContent = countLine();
      status.replaceChildren();
      if (!total) status.append(frag(`<div class="state"><p>${st.q.trim() ? 'Nothing matches that search.' : 'Nothing matches these filters.'}</p></div>`));
    } catch (err) {
      if (my !== gen) return;
      status.replaceChildren(errorState(err, () => void loadPage(my)));
      done = true;
    } finally {
      if (my === gen) loadingPage = false;
    }
    // Re-arm the observer: it only reports changes, and the sentinel may have stayed in range through the load
    // (tall screens, or a scroll during the fetch). observe() always delivers the current state once.
    if (my === gen && !done) {
      io.unobserve(sentinel);
      io.observe(sentinel);
    }
  }

  function reload() {
    const my = ++gen;
    next = 0;
    total = 0;
    done = false;
    loadingPage = false;
    grid.replaceChildren();
    count.textContent = '';
    if (document.activeElement !== input) input.value = st.q;
    input.placeholder = `Search ${(lib?.name ?? 'the library').toLowerCase()}`;
    renderTools();
    void renderRail(my);
    void loadPage(my);
  }

  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) void loadPage(gen);
  }, { rootMargin: '600px 0px' });
  io.observe(sentinel);

  (async () => {
    try {
      views = await api.views();
    } catch (err) {
      root.replaceChildren(errorState(err));
      return;
    }
    if (!viewId || !views.some((v) => v.id === viewId)) {
      const first = views[0];
      if (!first) {
        root.replaceChildren(frag(`<div class="state"><p>No libraries on this Jellyfin server yet.</p></div>`));
        return;
      }
      viewId = first.id;
      lib = first;
      if (root.isConnected) setTitle(first.name);
      renderTabs();
      go(href('browse', viewId, stateQuery(st)), true); // → update() → reload()
      return;
    }
    lib = views.find((v) => v.id === viewId);
    if (lib && root.isConnected) setTitle(lib.name);
    renderTabs();
    reload();
  })();
  status.replaceChildren(loading());

  return {
    el: root,
    title: 'Library',
    nav: 'library',
    update(nr) {
      if (nr.arg !== viewId) return false;
      st = readState(nr.query);
      if (views.length) reload();
      return true;
    },
    dispose() {
      io.disconnect();
      typed.cancel();
      gen++;
    },
  };
}
