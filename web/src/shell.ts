// App shell. Phone: top bar (back or title, user chip), the busy alert slot, the TV strip (→ #/tv), the view, the
// bottom nav (Library / On the TV / Movie night / Accounts). Desktop ≥ 1024 px: left rail (title, nav, user), the
// view, and a right "On the TV" rail whose content task B provides (setTvRail); until then a small summary.
import { esc, frag } from './dom';
import { icons } from './icons';
import { renderBusyAlert, onPlayState } from './play';
import { parseHash, routeFactory, type Route, type View } from './router';
import { onMessage, session } from './ws';

const NAV = [
  { key: 'library', label: 'Library', href: '#/', icon: icons.library },
  { key: 'tv', label: 'On the TV', href: '#/tv', icon: icons.tv },
  { key: 'night', label: 'Movie night', href: '#/night', icon: icons.night },
  { key: 'accounts', label: 'Accounts', href: '#/accounts', icon: icons.accounts },
] as const;

const AVATAR = ['#7691db', '#4fa38a', '#c97ab8', '#d6a03a', '#e06a5a', '#6fb1c9'];
export function avatarColour(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR[h % AVATAR.length]!;
}

/** "linked" / "guest" / "not linked" for the user chip. */
export function userStatus(): string {
  if (session.user?.linked) return 'Jellyfin · linked';
  if (session.account?.asGuest) return 'Guest view';
  return 'Not linked';
}

let tvRailRenderer: ((slot: HTMLElement) => void) | null = null;
/** Task B: take over the desktop right rail (called again on every TV / session change). */
export function setTvRail(fn: (slot: HTMLElement) => void) {
  tvRailRenderer = fn;
  renderTv();
}

/** The integration starts Jamfin itself when asked to play (a launch / power-on entity is configured). */
export const canLaunch = (): boolean => (session.tv?.features ?? session.features)?.launch === true;

/** What to do to play when Jamfin isn't open: only promise it opens by itself when the integration can do that. */
export const openHint = (): string => (canLaunch() ? 'Jamfin opens when you play' : 'Open Jamfin on the TV to play');

/** TV strip text: the TV's name and what it's doing. */
export function tvLine(): { name: string; state: string; dot: 'off' | 'on' | 'play' } {
  const tv = session.tv;
  const name = tv?.name ?? session.tvs.find((t) => t.id === session.tvId)?.name ?? '';
  if (!session.tvs.length && !tv) return { name: 'NO TV', state: 'No Jamfin TV in Home Assistant yet', dot: 'off' };
  if (!tv || !tv.available || tv.power !== 'on') return { name, state: `TV off · ${openHint()}`, dot: 'off' };
  const title = tv.item?.title ? (tv.item.series ? `${tv.item.series} · ${tv.item.title}` : tv.item.title) : null;
  if (tv.playing || tv.paused) {
    const who = tv.activeProfile?.name ? ` · ${tv.activeProfile.name}` : '';
    return { name, state: `${tv.paused ? 'Paused' : 'Playing'}${title ? ` ${title}` : ''}${who}`, dot: 'play' };
  }
  return { name, state: tv.jamfinOpen ? 'Jamfin is open' : `TV on · ${openHint()}`, dot: 'on' };
}

let root: HTMLElement;
/** Hash changes since load: Back goes back in history only when there is somewhere to go in this panel. */
let navCount = 0;
let current: { route: Route; view: View } | null = null;

export function mountShell(host: HTMLElement) {
  root = frag(`<div class="app">
    <aside class="rail" aria-label="Jamfin">
      <span class="rail-title">Jamfin</span>
      <nav class="rail-nav">${NAV.map((n) => `<a href="${n.href}" data-nav="${n.key}">${n.icon}<span>${n.label}</span></a>`).join('')}</nav>
      <a class="rail-user" href="#/accounts" data-user></a>
    </aside>
    <div class="main">
      <header class="top">
        <a class="iconb back" href="#/" aria-label="Back" hidden>${icons.back}</a>
        <h1 class="top-title">Jamfin</h1>
        <a class="chip" href="#/accounts" data-chip></a>
      </header>
      <div id="conn" class="conn" role="status" hidden>Reconnecting…</div>
      <div id="alert" class="alert-slot"></div>
      <a class="strip" href="#/tv" data-strip hidden></a>
      <main id="view" class="view"></main>
    </div>
    <aside class="tvrail" id="tv-rail" aria-label="On the TV"></aside>
    <nav class="bnav" aria-label="Sections">${NAV.map((n) => `<a href="${n.href}" data-nav="${n.key}">${n.icon}<span>${n.label}</span></a>`).join('')}</nav>
  </div>`);
  host.replaceChildren(root);

  const back = root.querySelector<HTMLAnchorElement>('.back')!;
  back.onclick = (e) => {
    // Back to where we came from when there is history in this panel; else the library.
    if (navCount > 0) {
      e.preventDefault();
      history.back();
    }
  };

  onMessage((m) => {
    if (m.type === 'status' || m.type === 'hello') renderUser();
    if (m.type === 'status') root.querySelector<HTMLElement>('#conn')!.hidden = session.connected || !everConnected();
    if (m.type === 'hello' || m.type === 'tv' || m.type === 'tvs' || m.type === 'status') renderTv();
  });
  onPlayState(() => renderBusyAlert(root.querySelector('#alert')!));
  window.addEventListener('hashchange', () => {
    navCount++;
    route();
  });
  renderUser();
  renderTv();
  route();
}

let connectedOnce = false;
const everConnected = () => (connectedOnce ||= session.connected);

function renderUser() {
  const u = session.user;
  const chip = root.querySelector<HTMLElement>('[data-chip]')!;
  const railUser = root.querySelector<HTMLElement>('[data-user]')!;
  if (!u) {
    chip.innerHTML = '';
    chip.hidden = true;
    railUser.innerHTML = '';
    return;
  }
  chip.hidden = false;
  const initial = esc((u.name.trim()[0] ?? '?').toUpperCase());
  const av = `<i class="av" style="background:${avatarColour(u.id)}" aria-hidden="true">${initial}</i>`;
  const st = userStatus();
  chip.setAttribute('aria-label', `Your account: ${u.name} (${st})`);
  chip.dataset.state = u.linked ? 'linked' : session.account?.asGuest ? 'guest' : 'unlinked';
  chip.innerHTML = `${av}<span class="chip-name">${esc(u.name)}</span>${u.linked ? '' : `<span class="chip-tag">${session.account?.asGuest ? 'guest' : 'link'}</span>`}`;
  railUser.innerHTML = `${av}<span><span class="ru-name">${esc(u.name)}</span><span class="ru-sub">${esc(st)}</span></span>`;
}

function renderTv() {
  if (!root) return;
  const strip = root.querySelector<HTMLElement>('[data-strip]')!;
  const t = tvLine();
  strip.innerHTML = `<i class="dot ${t.dot}" aria-hidden="true"></i><span><span class="kick">${esc(t.name.toUpperCase())}</span><span class="strip-state">${esc(t.state)}</span></span>`;
  const rail = root.querySelector<HTMLElement>('#tv-rail')!;
  if (tvRailRenderer) {
    tvRailRenderer(rail);
    return;
  }
  const who = session.user?.name ? ` · AS ${session.user.name.toUpperCase()}` : '';
  const poster = session.tv?.item?.poster ?? null;
  rail.innerHTML = `<span class="kick">ON ${esc(t.name.toUpperCase() || 'THE TV')}${esc(who)}</span>
    ${poster ? `<img class="tvr-art" src="${esc(poster)}" alt="">` : ''}
    <p class="tvr-state"><i class="dot ${t.dot}" aria-hidden="true"></i>${esc(t.state)}</p>
    <a class="btn" href="#/tv">Open the remote</a>`;
}

function route() {
  const r = parseHash();
  if (current && current.route.name === r.name && current.view.update?.(r)) {
    current.route = r;
    return;
  }
  current?.view.dispose?.();
  const factory = routeFactory(r.name) ?? routeFactory('')!;
  const view = factory(r);
  current = { route: r, view };
  const host = root.querySelector<HTMLElement>('#view')!;
  host.replaceChildren(view.el);
  root.dataset.view = r.name || 'home';
  root.classList.toggle('immersive', !!view.immersive);
  root.querySelector('.top-title')!.textContent = view.title;
  root.querySelector<HTMLElement>('.back')!.hidden = !view.back;
  root.querySelector<HTMLElement>('[data-strip]')!.hidden = !view.strip;
  for (const a of root.querySelectorAll<HTMLElement>('[data-nav]')) {
    const on = a.dataset.nav === view.nav;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  renderBusyAlert(root.querySelector('#alert')!);
  window.scrollTo({ top: 0 });
}

/** Set the top bar title after load (detail pages). */
export function setTitle(t: string) {
  root.querySelector('.top-title')!.textContent = t;
}
