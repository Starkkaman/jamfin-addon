// Movie night core, shared by the panel (#/night, views/night.ts) and the guest page (/j/<token>, guest/main.ts):
// the transport seam (`nightHost`: how commands travel, where posters come from, what an HA user gets on top: trailers,
// Play on the TV, Open in Jellyfin), the local countdown clock, patch() / twoTap() / say(). Nothing here may import
// panel-only modules (ws, router, shell, play): the guest bundle runs under a strict CSP without them.
import type { NightView } from '../types';

export interface Screen {
  kind: string;
  el: HTMLElement;
  update(nv: NightView): void;
  dispose?(): void;
}

export type NightReply = { ok: true; data?: unknown } | { ok: false; code: string; error?: string };

/** What the champion screen adds for HA users (never for guests): Play on the TV, Open in Jellyfin. */
export interface ChampionExtras {
  /** Buttons / links for this film (HTML). */
  html(filmId: string): string;
  /** After the screen is drawn (fill links that need a reply, sync the Play button); returns a cleanup. */
  mount(page: HTMLElement, filmId: string, line: HTMLElement): void;
  /** A click inside the screen; true = handled. */
  click(b: HTMLElement, filmId: string, line: HTMLElement): Promise<boolean>;
  dispose(): void;
}

export interface NightHost {
  request(msg: { type: string; [k: string]: unknown }): Promise<NightReply>;
  /** Poster URL of a film (the panel's art proxy, or the guest link's). */
  poster(id: string, w: number): string;
  /** Trailer page for a film (HA users), null = none (guests). */
  trailer: ((id: string) => string) | null;
  /** The name for "New night" (the HA name). */
  myName(): string;
  /** Champion extras (HA users), null = guests. */
  champion: (() => ChampionExtras) | null;
  /** A view that came back in a command reply. */
  apply(nv: NightView): void;
}

export const nightHost: NightHost = {
  request: async () => ({ ok: false, code: 'disconnected' }),
  poster: (id, w) => `art/${encodeURIComponent(id)}/Primary?w=${w}`,
  trailer: null,
  myName: () => '',
  champion: null,
  apply: () => {},
};

export function setNightHost(h: Partial<NightHost>) {
  Object.assign(nightHost, h);
}

/** performance.now() when the current countdown fires (null = none / paused). */
export const clock: { ends: number | null; ms: number } = { ends: null, ms: 0 };

export function setClock(nv: NightView) {
  clock.ends = nv.countdown && !nv.paused ? performance.now() + nv.countdown.leftMs : null;
  clock.ms = nv.countdown?.ms ?? 0;
}

/** Seconds shown by a countdown at `now` (null while its wait runs, e.g. the picks reveal). */
export function countdownSecs(ends: number, ms: number, now = performance.now()): number | null {
  const left = ends - now;
  if (left > ms) return null;
  return Math.max(0, Math.ceil(left / 1000));
}

/** Live countdown text: [data-cd="Results in {n}"] (+ data-wait shown while the count hasn't started). */
export function tick(root: ParentNode) {
  for (const c of root.querySelectorAll<HTMLElement>('[data-cd]')) {
    const n = clock.ends === null ? null : countdownSecs(clock.ends, clock.ms);
    const t = n === null ? (c.dataset.wait ?? '') : c.dataset.cd!.replace('{n}', String(n));
    if (c.textContent !== t) c.textContent = t;
  }
}

const ERRORS: Record<string, string> = {
  no_night: 'No movie night is running.',
  not_joined: 'Join the night first.',
  full: 'The night is full.',
  joins: 'Too many joins tonight. Ask the host.',
  name: 'Pick a name of 1 to 20 characters.',
  name_taken: 'Someone already has that name. Try another.',
  gone: 'The host took you out of the night.',
  not_now: 'That can’t be done right now.',
  host_only: 'Only the host can do that.',
  picks_full: 'You already have all your picks. Take one out first.',
  already: 'You already picked that film.',
  unfit: 'That film doesn’t fit tonight’s theme.',
  unknown_film: 'That film isn’t in the library any more.',
  rate_limited: 'Slow down a little and try again.',
  not_linked: 'Link your Jellyfin account to pick films.',
  disconnected: 'Not connected to the add-on. Try again in a moment.',
  offline: 'Not connected. Trying again…',
  timeout: 'No answer from the add-on.',
  cookies: 'Your browser blocked this page’s cookie. Allow cookies for this site and reload.',
  no_server: 'No Jellyfin server known yet.',
};
export const NIGHT_MESSAGES = ERRORS;
export const nightError = (code: string, error?: string) => ERRORS[code] ?? (error || 'That didn’t work.');

/** Send a night command; returns a friendly error line or null. A view in the reply is applied at once. */
export async function nightSend(msg: { type: string; [k: string]: unknown }): Promise<string | null> {
  const r = await nightHost.request(msg);
  if (r.ok) {
    const d = r.data as { view?: NightView } | NightView | undefined;
    if (d && 'phase' in d) nightHost.apply(d);
    else if (d && 'view' in d && d.view) nightHost.apply(d.view);
    return null;
  }
  return nightError(r.code, r.error);
}

/** A status line that clears itself after 8 s. */
export function say(line: HTMLElement, text: string | null, tone: 'ok' | 'err' = 'err') {
  line.className = tone === 'err' ? 'err' : 'quiet';
  line.setAttribute('role', tone === 'err' ? 'alert' : 'status');
  line.textContent = text ?? '';
  clearTimeout(Number(line.dataset.t ?? 0));
  if (text) line.dataset.t = String(window.setTimeout(() => (line.textContent = ''), 8000));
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

/** A stable tint (0–7) for a film or player id: avatar colours and the poster fallback (classes, no inline styles). */
export function tintOf(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 8;
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
