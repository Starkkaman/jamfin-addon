// Host only: "Invite a guest" (night2.host.guestlink → {url, expiresAt}). A sheet with a QR code drawn here
// (qrcode-generator, no external service), the link in mono with Copy, when it ends. The link is only kept in this
// sheet: never stored, never logged; closing the sheet drops it.
import qrcode from 'qrcode-generator';
import { esc, frag } from '../dom';
import { request } from '../ws';
import { nightError } from './parts';

/** server/src/guest/protocol.ts GuestLinkReply (not re-exported by server/src/protocol.ts yet). */
interface GuestLink {
  url: string;
  expiresAt: string;
}

function qrSvg(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  return `<svg class="mn-qr" viewBox="0 0 ${n + 8} ${n + 8}" role="img" aria-label="QR code of the guest link" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

async function copy(text: string, field: HTMLInputElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    field.focus();
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/** Ask for a link and show it; errors go to `onError`. */
export async function inviteGuest(onError: (text: string) => void) {
  const r = await request({ type: 'night2.host.guestlink' });
  if (!r.ok) return onError(r.code === 'error' ? r.error || 'Guest links aren’t set up in the add-on’s options.' : nightError(r.code, r.error));
  const link = r.data as GuestLink;
  const ends = new Date(link.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const prev = document.activeElement as HTMLElement | null;
  const scrim = frag(`<div class="mn-scrim" data-testid="night-invite"><div class="mn-sheet" role="dialog" aria-modal="true" aria-label="Invite a guest">
    <div class="mn-sheet-h"><h2 class="kick">INVITE A GUEST</h2><button type="button" class="btn" data-close>Done</button></div>
    <div class="mn-sheet-b mn-invite">
      ${qrSvg(link.url)}
      <p>Guests scan this or open the link on their phone. No Home Assistant account needed.</p>
      <div class="mn-link"><label class="sr" for="mn-guest-url">Guest link</label><input id="mn-guest-url" class="mn-input" readonly value="${esc(link.url)}"><button type="button" class="btn gold" data-act="copy">Copy</button></div>
      <p class="mn-why" role="status" data-p="copied">Works tonight only · ends ${esc(ends)}</p>
      <p class="mn-why">Guests pick from your library: only tonight’s films, nothing else.</p>
    </div></div></div>`);
  const field = scrim.querySelector<HTMLInputElement>('input')!;
  const close = () => {
    scrim.remove();
    document.removeEventListener('keydown', key);
    prev?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  scrim.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    if (t === scrim || t.closest('[data-close]')) return close();
    if (t.closest('[data-act=copy]')) {
      const ok = await copy(link.url, field);
      scrim.querySelector('[data-p=copied]')!.textContent = ok ? `Copied · works tonight only · ends ${ends}` : 'Select the link and copy it.';
    }
  });
  document.addEventListener('keydown', key);
  document.body.append(scrim);
  scrim.querySelector<HTMLElement>('[data-act=copy]')!.focus();
}
