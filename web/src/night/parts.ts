// Movie night shared pieces: film art + meta, player rows with pick dots, the bracket, the theme sheet, the toast,
// error lines and the local countdown (views carry `leftMs` at send time; the browser counts down itself).
import { esc, el, frag, sized } from '../dom';
import { avatarColour } from '../shell';
import type { NightEntryView, NightFilmView, NightPlayerView, NightRoundView, NightThemeView, NightView } from '../types';

export const NIGHT_MESSAGES: Record<string, string> = {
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
  timeout: 'No answer from the add-on.',
};
export const nightError = (code: string, error?: string) => NIGHT_MESSAGES[code] ?? (error || 'That didn’t work.');

/** Poster URL through the add-on's art proxy (relative: works under ingress). */
export const posterUrl = (id: string, w: number) => sized(`art/${encodeURIComponent(id)}/Primary`, w)!;

export function art(f: NightFilmView | null | undefined, w = 300): string {
  if (!f) return '<span class="noart">?</span>';
  return `<span class="noart" aria-hidden="true">${esc(f.title)}</span><img src="${esc(posterUrl(f.id, w))}" alt="" loading="lazy">`;
}

export function minutes(m: number | null): string {
  if (!m) return '';
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`;
}

/** 1999 · 1 h 42 · PG */
export const filmMeta = (f: NightFilmView) => [f.year ?? '', minutes(f.runtimeMin), f.officialRating ?? ''].filter(Boolean).join(' · ');

export const pickedBy = (e: NightEntryView | null | undefined) => (e && e.pickedBy.length ? `Picked by ${e.pickedBy.map((p) => p.name).join(', ')}` : '');

export const initial = (s: string) => esc((s.trim()[0] ?? '?').toUpperCase());

/** Player row: avatar, name, Host tag, picks as dots (counts only), away / ready / voted note. */
export function playerRow(p: NightPlayerView, nv: NightView, opts: { votes?: boolean; remove?: boolean } = {}): string {
  const me = nv.me?.id === p.id;
  const dots = Array.from({ length: nv.picksEach }, (_, i) => `<i class="${i < p.picks ? 'on' : ''}"></i>`).join('');
  const note = p.away ? 'Away' : opts.votes ? (p.voted ? 'Voted' : 'Deciding') : p.ready ? 'Ready' : '';
  return `<div class="mn-player${p.away ? ' away' : ''}" data-player="${esc(p.id)}">
    <i class="av" style="background:${avatarColour(p.id)}" aria-hidden="true">${initial(p.name)}</i>
    <span class="pname">${esc(p.name)}${me ? ' <span class="dim">(you)</span>' : ''}${p.host ? '<span class="mn-tag">HOST</span>' : ''}${p.kind === 'guest' ? '<span class="mn-tag guest">GUEST</span>' : ''}</span>
    ${opts.votes ? '' : `<span class="mn-dots" role="img" aria-label="${p.picks} of ${nv.picksEach} picked">${dots}</span>`}
    ${note ? `<span class="pnote">${note}</span>` : ''}
    ${opts.remove ? `<button type="button" class="btn mn-out" data-act="remove" data-player="${esc(p.id)}" aria-label="Take ${esc(p.name)} out">Take out</button>` : ''}
  </div>`;
}

/** Film lookup from the entries (bracket on). */
export const entryOf = (nv: NightView, id: string | null | undefined) => (id ? (nv.entries.find((e) => e.film.id === id) ?? null) : null);

/** The bracket: one column per round; byes in round 1, open slots later; the current match outlined. */
export function bracketHtml(nv: NightView, rounds: NightRoundView[]): string {
  const now = nv.match && nv.phase !== 'champion' ? [nv.match.a, nv.match.b] : null;
  const name = (id: string | null, r: number, m: { winner: string | null }) => {
    if (!id) return `<span><span class="${r === 0 ? 'bye' : 'tbd'}">${r === 0 ? 'Bye' : 'To be decided'}</span></span>`;
    const t = entryOf(nv, id)?.film.title ?? '?';
    const cls = m.winner ? (m.winner === id ? 'w' : 'l') : '';
    return `<span><span class="${cls}">${esc(t)}</span>${m.winner === id ? '<span class="v" aria-label="won">✓</span>' : ''}</span>`;
  };
  return `<div class="mn-bracket" role="list" aria-label="Bracket">${rounds
    .map(
      (r, ri) => `<div class="mn-round" role="listitem"><span class="kick">${esc(r.name)}</span>${r.matches
        .map((m) => {
          const cur = now && m.a === now[0] && m.b === now[1] && !m.winner;
          return `<div class="mn-m${cur ? ' now' : ''}"${cur ? ' aria-current="true"' : ''}>${name(m.a, ri, m)}${name(m.b, ri, m)}</div>`;
        })
        .join('')}</div>`,
    )
    .join('')}</div>`;
}

let toastTimer = 0;
/** A short note at the bottom (e.g. a pick the theme change took out). */
export function toast(text: string) {
  document.querySelector('.mn-toast')?.remove();
  const t = el('div', 'mn-toast', esc(text));
  t.setAttribute('role', 'status');
  t.dataset.testid = 'night-toast';
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.remove(), 6000);
}

/** Bottom sheet with a list of options (the theme list). Escape / scrim tap closes. */
export function sheet(title: string, options: { value: string; label: string; on: boolean; note?: string }[], onPick: (v: string) => void) {
  const prev = document.activeElement as HTMLElement | null;
  const scrim = frag(`<div class="mn-scrim" data-testid="night-sheet"><div class="mn-sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="mn-sheet-h"><h2 class="kick">${esc(title)}</h2><button type="button" class="btn" data-close>Done</button></div>
    <div class="mn-sheet-b">${options.map((o) => `<button type="button" class="mn-opt" data-v="${esc(o.value)}" aria-pressed="${o.on}"><span>${esc(o.label)}</span>${o.note ? `<span class="n">${esc(o.note)}</span>` : ''}</button>`).join('')}</div>
  </div></div>`);
  const close = () => {
    scrim.remove();
    document.removeEventListener('keydown', key);
    prev?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  scrim.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t === scrim || t.closest('[data-close]')) return close();
    const o = t.closest<HTMLElement>('[data-v]');
    if (o) {
      close();
      onPick(o.dataset.v!);
    }
  });
  document.addEventListener('keydown', key);
  document.body.append(scrim);
  scrim.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView({ block: 'center' });
  (scrim.querySelector<HTMLElement>('[aria-pressed=true]') ?? scrim.querySelector<HTMLElement>('[data-close]'))?.focus();
}

export const themeName = (t: NightThemeView) => (t.kind === 'any' ? 'Anything' : t.name);

/** Seconds shown by a countdown at `now` (null while its wait runs, e.g. the picks reveal). */
export function countdownSecs(ends: number, ms: number, now = performance.now()): number | null {
  const left = ends - now;
  if (left > ms) return null;
  return Math.max(0, Math.ceil(left / 1000));
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
