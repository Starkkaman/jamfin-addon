// Play on the TV (`tv.play`) and the busy alert. When another profile is watching, the server refuses with
// {code: 'busy', profileName, title, positionS}: the orange alert shows at the top of the page, every play button
// ([data-play]) stays disabled until "Got it", and the next play sends `force: true`. Other refusals come back to the
// caller as a quiet line of text.
import { esc, frag } from './dom';
import { clock } from './format';
import { session, request } from './ws';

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
    b.disabled = busy !== null || b.dataset.off === '1';
  }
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

/** Friendly line for a TV command refusal (quiet inline text). */
export function tvMessage(code: string, error?: string): string {
  return MESSAGES[code] ?? (error || 'The TV couldn’t do that.');
}

export type PlayOutcome = { ok: true } | { ok: false; busy: true } | { ok: false; busy: false; code: string; message: string };

/** Ask the TV to play. Resolves with the outcome; a busy refusal also raises the alert. */
export async function playOnTv(itemId: string, opts: { fromStart?: boolean; trailer?: boolean } = {}): Promise<PlayOutcome> {
  if (busy) return { ok: false, busy: true };
  const force = forceNext;
  const r = await request({ type: 'tv.play', itemId, ...(opts.fromStart ? { fromStart: true } : {}), ...(opts.trailer ? { trailer: true } : {}), ...(force ? { force: true } : {}) });
  if (r.ok) {
    if (force) {
      forceNext = false;
      stopping = null;
      changed();
    }
    return { ok: true };
  }
  if (r.code === 'busy') {
    busy = {
      profileName: typeof r.profileName === 'string' ? r.profileName : 'Someone',
      title: typeof r.title === 'string' ? r.title : null,
      positionS: typeof r.positionS === 'number' ? r.positionS : null,
    };
    forceNext = false;
    changed();
    window.scrollTo({ top: 0 });
    return { ok: false, busy: true };
  }
  return { ok: false, busy: false, code: r.code, message: MESSAGES[r.code] ?? (r.error || 'The TV couldn’t play that.') };
}
