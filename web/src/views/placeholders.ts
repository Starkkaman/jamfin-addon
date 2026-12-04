// Placeholder views for #/tv, #/night and #/accounts until task B (web app part B) registers the real screens with
// registerRoute() (same names; the last registration wins).
import { el, esc, frag } from '../dom';
import { tvLine, userStatus } from '../shell';
import { themeControl } from '../theme';
import { registerRoute } from '../router';
import { session } from '../ws';

export function registerPlaceholders() {
  registerRoute('tv', () => {
    const root = el('div', 'ph');
    const t = tvLine();
    root.append(frag(`<div class="card-note"><span class="kick">${esc(t.name.toUpperCase() || 'THE TV')}</span><h2>On the TV</h2><p>${esc(t.state)}</p><p class="dim">The remote arrives here soon.</p></div>`));
    return { el: root, title: 'On the TV', nav: 'tv' };
  });
  registerRoute('night', () => {
    const root = el('div', 'ph');
    root.append(frag(`<div class="card-note"><h2>Movie night</h2><p class="dim">Setting up a movie night from here arrives soon. You can start one on the TV.</p></div>`));
    return { el: root, title: 'Movie night', nav: 'night' };
  });
  registerRoute('accounts', () => {
    const root = el('div', 'ph');
    const u = session.user;
    root.append(frag(`<div class="card-note"><h2>${esc(u?.name ?? 'Your account')}</h2><p>${esc(userStatus())}${u?.jellyfinName ? ` as ${esc(u.jellyfinName)}` : ''}</p><p class="dim">Linking your Jellyfin account from here arrives soon.</p></div>`));
    const theme = frag(`<section class="sec"><div class="sech"><h2 class="kick">THEME</h2></div></section>`);
    theme.append(themeControl());
    root.append(theme);
    return { el: root, title: 'Accounts', nav: 'accounts' };
  });
}
