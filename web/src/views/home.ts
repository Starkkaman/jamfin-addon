// Library home (#/): search field (→ #/search), Continue watching (16:9 + progress), Next up, Recently added per
// library ("See all" → the browser sorted by date added), Collections chips.
import { api } from '../api';
import { errorState, loading, posterCard, row, section, wideCard } from '../components';
import { el, esc, frag } from '../dom';
import { icons } from '../icons';
import { go, href, type View } from '../router';
import { onMessage, session } from '../ws';

export function homeView(): View {
  const root = el('div', 'home');
  const form = frag(`<form role="search"><label class="sbox">${icons.search}<span class="sr">Search</span>
    <input type="search" name="q" placeholder="Search films, shows, people" autocomplete="off" enterkeyhint="search"></label></form>`);
  form.onsubmit = (e) => {
    e.preventDefault();
    const q = (form.querySelector('input') as HTMLInputElement).value.trim();
    if (q) go(href('search', '', { q }));
  };
  const body = el('div', 'home-body');
  const unsub: (() => void)[] = [];
  root.append(form, body);

  const load = async () => {
    body.replaceChildren(loading());
    try {
      const [home, views] = await Promise.all([api.home(), api.views().catch(() => [])]);
      body.replaceChildren();
      const who = session.user?.name ? ` · ${session.user.name.toUpperCase()}` : '';
      if (home.continueWatching.length) {
        const sec = section(`CONTINUE WATCHING${who}`, row(home.continueWatching.map(wideCard), 'wide'));
        body.append(sec);
        // The hello may land after the library: name the row then.
        if (!who) {
          const off = onMessage((m) => {
            if (m.type !== 'hello') return;
            off();
            sec.querySelector('h2')!.textContent = `CONTINUE WATCHING · ${m.user.name.toUpperCase()}`;
          });
          unsub.push(off);
        }
      }
      if (home.nextUp.length) body.append(section('NEXT UP', row(home.nextUp.map(wideCard), 'wide')));
      for (const r of home.recentlyAdded) {
        if (!r.items.length) continue;
        body.append(section(`RECENTLY ADDED · ${r.library.name.toUpperCase()}`, row(r.items.map((it) => posterCard(it, { meta: false, width: 220 })), 'posters'), href('browse', r.library.id, { sort: 'added' })));
      }
      if (home.collections.length) {
        const chips = el('div', 'chips wrap');
        for (const c of home.collections) chips.append(frag(`<a class="chipbtn" href="${href('item', c.id)}">${esc(c.name)}</a>`));
        const boxsets = views.find((v) => v.kind === 'boxsets');
        body.append(section('COLLECTIONS', chips, boxsets ? href('browse', boxsets.id) : undefined));
      }
      if (views.length) {
        const libs = el('div', 'chips wrap');
        for (const v of views) libs.append(frag(`<a class="chipbtn" href="${href('browse', v.id)}">${esc(v.name)}${v.count !== null ? ` <span class="n">${v.count}</span>` : ''}</a>`));
        body.append(section('LIBRARIES', libs));
      }
      if (!body.childElementCount) body.append(frag(`<div class="state"><p>The library is empty so far.</p></div>`));
    } catch (err) {
      body.replaceChildren(errorState(err, () => void load()));
    }
  };
  void load();
  return { el: root, title: 'Jamfin', strip: true, nav: 'library', dispose: () => unsub.forEach((f) => f()) };
}
