// Play on the TV (`tv.play`) and the busy alert. When another profile is watching, the server refuses with
// {code: 'busy', profileName, title, positionS}: the orange alert shows at the top of the page, every play button
// ([data-play]) stays disabled until "Got it" (or until that profile stops: the alert follows session.tv), and only
// the next single play sends `force: true`. A play can take a while (the integration may power the TV on and start
// Jamfin first): the button says "Starting on <TV>…" until the TV answers. Other refusals come back to the caller as
// an error line (role=alert); notes (played without a profile) as a quiet line.
import { esc, frag } from './dom';
import { clock } from './format';
import { onMessage, session, request } from './ws';

/** How long the browser waits for a play (the server allows the integration 60 s). */
const PLAY_WAIT_MS = 70_000;

export interface Busy {
  profileName: string;
  title: string | null;
  positionS: number | null;
}

let busy: Busy | null = null;
/** "Got it" was tapped: the next play overrides. */
let forceNext = false;
/** Whose film the forced play stops (for the hint under the buttons). */
let stopping: string | null = null;
/** The TV the alert / pending force is about: picking another TV drops both. */
let aboutTv: string | null = null;
const subs = new Set<() => void>();
const changed = () => {
  syncButtons();
  for (const fn of [...subs]) fn();
};
/** Busy / force changes; returns an unsubscribe. */
export function onPlayState(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}
export const playState = () => ({ busy, forceNext, stopping });

/** Disable or enable every [data-play] button (call after rendering new ones too). */
export function syncButtons(root: ParentNode = document) {
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-play]')) {
    b.disabled = busy !== null || b.dataset.off === '1' || b.dataset.starting === '1';
  }
}

/** The alert and the pending force follow the TV: when the other profile stopped (or the TV is idle), or another
 *  TV was picked, they go. */
function followTv() {
  if (!busy && !forceNext) return;
  const tv = session.tv;
  const active = aboutTv === session.tvId && !!tv && tv.available && (tv.playing || tv.paused);
  if (busy && active && (tv.activeProfile?.name ?? busy.profileName) === busy.profileName) return;
  if (!busy && active) return;
  busy = null;
  forceNext = false;
  stopping = null;
  changed();
}
onMessage((m) => {
  if (m.type === 'tv' || m.type === 'tvs' || m.type === 'hello') followTv();
});

/** The selected TV's name ("the TV" when unknown). */
export function tvName(): string {
  return session.tv?.name ?? session.tvs.find((t) => t.id === session.tvId)?.name ?? 'the TV';
}

export function busyText(b: Busy): string {
  const what = b.title ? `${b.profileName} is watching ${b.title}` : `${b.profileName} is watching something`;
  return b.positionS !== null && b.positionS > 0 ? `${what} on the TV (${clock(b.positionS)} in).` : `${what} on the TV.`;
}

/** The alert element (the shell keeps it at the top of the page). */
export function renderBusyAlert(slot: HTMLElement) {
  slot.replaceChildren();
  if (!busy) return;
  const poster = session.tv?.item?.poster ?? null;
  const a = frag(`<div class="busy" role="alert" data-testid="busy">
    <p>${poster ? `<img src="${esc(poster)}" alt="">` : ''}<span><b></b> Playing this would stop it.</span></p>
    <button type="button" class="btn ink">Got it</button>
  </div>`);
  a.querySelector('b')!.textContent = busyText(busy);
  a.querySelector('button')!.onclick = () => {
    stopping = busy?.profileName ?? null;
    busy = null;
    forceNext = true;
    changed();
    followTv();
  };
  slot.append(a);
}

const MESSAGES: Record<string, string> = {
  not_in_foreground: 'Jamfin isn’t open on the TV. Open it on the TV and try again.',
  offline: 'The TV is off or Jamfin isn’t running.',
  no_trailer: 'There’s no trailer the TV can play for this.',
  not_linked: 'Link your Jellyfin account to play on the TV.',
  no_tv: 'No Jamfin TV found in Home Assistant.',
  unavailable: 'The TV isn’t available right now.',
  disconnected: 'Not connected to the add-on. Try again in a moment.',
  timeout: 'The TV didn’t answer in time.',
};

/** Codes whose server text says it best (e.g. "Demo TV can't play trailers yet (needs a newer Jamfin)."). */
const SERVER_TEXT = new Set(['unavailable']);

/** Friendly line for a TV command refusal (an error line). */
export function tvMessage(code: string, error?: string): string {
  if (SERVER_TEXT.has(code) && error) return error;
  return MESSAGES[code] ?? (error || 'The TV couldn’t do that.');
}

/** A result line under the buttons: an error (role=alert, error colour) or a quiet line (success, notes). */
export function showLine(line: HTMLElement, text: string | null, tone: 'ok' | 'err' = 'ok') {
  line.className = tone === 'err' ? 'err' : 'quiet';
  line.setAttribute('role', tone === 'err' ? 'alert' : 'status');
  line.textContent = text ?? '';
}

export type PlayOutcome =
  | { ok: true; note: string | null }
  | { ok: false; busy: true }
  | { ok: false; busy: false; code: string; message: string };

/** "Starting on <TV>…" on a play button until the TV answers; returns the undo. Icon buttons keep their icon. */
function holdButton(btn: HTMLButtonElement): () => void {
  const html = btn.innerHTML;
  const label = btn.getAttribute('aria-label');
  const text = `Starting on ${tvName()}…`;
  btn.dataset.starting = '1';
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  if (btn.classList.contains('iconb')) btn.setAttribute('aria-label', text);
  else btn.textContent = text;
  return () => {
    delete btn.dataset.starting;
    btn.removeAttribute('aria-busy');
    btn.innerHTML = html;
    if (label !== null) btn.setAttribute('aria-label', label);
    syncButtons(btn.parentElement ?? document);
  };
}

/** Ask the TV to play. Resolves with the outcome; a busy refusal also raises the alert. `button` shows the
 *  "Starting on <TV>…" state while the TV powers on / opens Jamfin. */
export async function playOnTv(itemId: string, opts: { fromStart?: boolean; trailer?: boolean; button?: HTMLButtonElement } = {}): Promise<PlayOutcome> {
  if (busy) return { ok: false, busy: true };
  // "Got it" covers this one request only, whatever its outcome.
  const force = forceNext;
  if (force) {
    forceNext = false;
    stopping = null;
    changed();
  }
  const release = opts.button ? holdButton(opts.button) : null;
  const r = await request(
    { type: 'tv.play', itemId, ...(opts.fromStart ? { fromStart: true } : {}), ...(opts.trailer ? { trailer: true } : {}), ...(force ? { force: true } : {}) },
    PLAY_WAIT_MS,
  );
  release?.();
  if (r.ok) {
    const note = (r.data as { note?: unknown } | undefined)?.note;
    return { ok: true, note: typeof note === 'string' && note ? note : null };
  }
  if (r.code === 'busy') {
    aboutTv = session.tvId;
    busy = {
      profileName: typeof r.profileName === 'string' ? r.profileName : 'Someone',
      title: typeof r.title === 'string' ? r.title : null,
      positionS: typeof r.positionS === 'number' ? r.positionS : null,
    };
    changed();
    window.scrollTo({ top: 0 });
    return { ok: false, busy: true };
  }
  return { ok: false, busy: false, code: r.code, message: SERVER_TEXT.has(r.code) && r.error ? r.error : (MESSAGES[r.code] ?? (r.error || 'The TV couldn’t play that.')) };
}
