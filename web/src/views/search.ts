// Search (#/search?q=): one field (debounced 300 ms, the URL follows), results grouped: films, shows, episodes,
// people.
import { api } from '../api';
import { errorState, loading, posterCard, row, section, wideCard } from '../components';
import { debounce, el, esc, frag, sized } from '../dom';
import { icons } from '../icons';
import { go, href, type Route, type View } from '../router';

export function searchView(r: Route): View {
  let q = r.query.get('q') ?? '';
  let gen = 0;
  const root = el('div', 'search');
  const box = frag(`<label class="sbox">${icons.search}<span class="sr">Search</span>
    <input type="search" placeholder="Search films, shows, people" autocomplete="off" enterkeyhint="search" data-testid="search-q"></label>`);
  const input = box.querySelector('input')!;
  input.value = q;
  const body = el('div', 'results');
  root.append(box, body);
  const typed = debounce(() => go(href('search', '', { q: input.value.trim() }), true), 300);
  input.addEventListener('input', typed);

  const load = async () => {
    const my = ++gen;
    const text = q.trim();
    if (!text) {
      body.replaceChildren(frag(`<div class="state"><p>Type a title, a show or a name.</p></div>`));
      return;
    }
    body.replaceChildren(loading('Searching…'));
    try {
      const res = await api.search(text);
      if (my !== gen) return;
      body.replaceChildren();
      const n = res.films.length + res.shows.length + res.episodes.length + res.people.length;
      body.append(frag(`<p class="kick count" data-testid="count">${n} ${n === 1 ? 'RESULT' : 'RESULTS'} FOR “${esc(text.toUpperCase())}”</p>`));
      const grid = (items: typeof res.films) => {
        const g = el('div', 'grid');
        g.append(...items.map((it) => posterCard(it)));
        return g;
      };
      if (res.films.length) body.append(section(`FILMS · ${res.films.length}`, grid(res.films)));
      if (res.shows.length) body.append(section(`SHOWS · ${res.shows.length}`, grid(res.shows)));
      if (res.episodes.length) body.append(section(`EPISODES · ${res.episodes.length}`, row(res.episodes.map(wideCard), 'wide')));
      if (res.people.length) {
        const ppl = res.people.map((p) => {
          const img = sized(p.image, 160);
          return frag(`<div class="person"><span class="art p23">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<span class="noart">${esc((p.name[0] ?? '?').toUpperCase())}</span>`}</span><span class="ct">${esc(p.name)}</span></div>`);
        });
        body.append(section(`PEOPLE · ${res.people.length}`, row(ppl, 'people')));
      }
      if (!n) body.append(frag(`<div class="state"><p>Nothing found for that.</p></div>`));
    } catch (err) {
      if (my === gen) body.replaceChildren(errorState(err, () => void load()));
    }
  };
  void load();
  queueMicrotask(() => {
    if (!q) input.focus();
  });
  return {
    el: root,
    title: 'Search',
    back: true,
    nav: 'library',
    update(nr) {
      q = nr.query.get('q') ?? '';
      if (document.activeElement !== input) input.value = q;
      void load();
      return true;
    },
    dispose: () => typed.cancel(),
  };
}
