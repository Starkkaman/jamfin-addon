// Shared pieces of the TV remote (the On the TV page and the desktop rail): the position now (extrapolated from
// position + updatedAt while playing), labels, the bias light words, and sending a tv.* command with an error
// line. Times use one format everywhere: m:ss, h:mm:ss from an hour (format.ts clock).
import { esc } from './dom';
import { clock } from './format';
import { showLine, tvMessage } from './play';
import type { ClientMessage, TvItem, TvState } from './types';
import { request, session } from './ws';

/** Seconds into the media now (moves while playing). */
export function positionNow(tv: TvState | null): number {
  if (!tv || tv.position === null) return 0;
  let p = tv.position;
  if (tv.playing && tv.updatedAt) {
    const at = Date.parse(tv.updatedAt);
    if (Number.isFinite(at)) p += Math.max(0, (Date.now() - at) / 1000);
  }
  return tv.duration ? Math.min(p, tv.duration) : p;
}

export { clock };

/** Something is on the TV (a film, an episode, a trailer). */
export const hasMedia = (tv: TvState | null): tv is TvState & { item: TvItem } => !!tv && tv.available && !!tv.item;

export function titleOf(tv: TvState): string {
  const it = tv.item;
  if (!it?.title) return tv.activeProfile?.name ? `${tv.activeProfile.name} is watching something` : 'Something is playing';
  return it.series ? `${it.series} · ${it.title}` : it.title;
}

/** "Ch 2 · The harbour" (or the year / kind when there are no chapters). */
export function chapterLine(tv: TvState): string {
  const c = tv.chapter !== null ? tv.chapters[tv.chapter] : undefined;
  if (c) return `Ch ${tv.chapter! + 1} · ${c.name}`;
  if (tv.kind === 'trailer' || tv.kind === 'preview') return 'Trailer';
  return tv.item?.year ? String(tv.item.year) : '';
}

/** Kicker: PLAYING · AS ADA / PAUSED / TV OFF / STOPPED (never PLAYING when nothing plays). */
export function kicker(tv: TvState): string {
  if (tv.paused) return 'PAUSED';
  if (!tv.playing) return tv.power === 'on' ? 'STOPPED' : 'TV OFF';
  return tv.activeProfile?.name ? `PLAYING · AS ${tv.activeProfile.name.toUpperCase()}` : 'PLAYING';
}

/** The TV plays under the viewer's own linked profile (a guest or an unlinked viewer never owns it). */
export function ownPlayback(tv: TvState): boolean {
  const a = session.account;
  const p = tv.activeProfile;
  if (!p) return true; // no profile info (protocol 1.3): nobody to ask about
  if (!a?.linked) return false;
  if (p.id && a.jellyfinUserId) return p.id === a.jellyfinUserId;
  // A private profile withholds its id: fall back to the name.
  return !!a.jellyfinName && p.name.toLowerCase() === a.jellyfinName.toLowerCase();
}

/** "Stop Ada’s film?" when Stop should ask first (someone else's playback), else null. */
export function stopQuestion(tv: TvState): string | null {
  if (ownPlayback(tv)) return null;
  if (tv.kind === 'trailer' || tv.kind === 'preview') return 'Stop the trailer?';
  const name = tv.activeProfile?.name || 'someone';
  return `Stop ${name}’s ${tv.kind === 'episode' ? 'episode' : 'film'}?`;
}

/** What a pending Stop confirm is about: any change here cancels it. */
export const stopSig = (tv: TvState | null) => JSON.stringify([session.tvId, tv?.item?.id ?? null, tv?.item?.title ?? null, tv?.kind ?? null, tv?.activeProfile ?? null, !!tv && hasMedia(tv)]);

export const BIAS_LABEL: Record<string, string> = { picture: 'Match the picture', film: 'Film colour', warm: 'Warm white' };
export const BIAS_DESC: Record<string, string> = { picture: 'Follows the colours on screen', film: 'Holds this film’s colour', warm: 'Soft warm white behind the TV' };
export const biasLabel = (m: string | null) => (m ? (BIAS_LABEL[m] ?? m[0]!.toUpperCase() + m.slice(1)) : '');
export function biasLine(tv: TvState): string {
  const b = tv.bias;
  if (!b?.on) return 'Off';
  return b.mode ? `On · ${BIAS_DESC[b.mode] ?? biasLabel(b.mode)}` : 'On';
}

const SEGMENTS: Record<string, string> = { intro: 'intro', recap: 'recap', credits: 'credits', preview: 'preview', commercial: 'ad', intermission: 'intermission' };
export const segmentLabel = (kind: string) => `Skip ${SEGMENTS[kind] ?? kind}`;

/** A bias switch (role=switch). */
export function switchHtml(on: boolean, label: string, attrs = ''): string {
  return `<button type="button" class="switch" role="switch" aria-checked="${on}" aria-label="${esc(label)}" ${attrs}><span></span></button>`;
}

/** Send a TV command; resolves with a friendly error line or null. */
export async function send(msg: ClientMessage): Promise<string | null> {
  const r = await request(msg);
  return r.ok ? null : tvMessage(r.code, r.error);
}

/** Show a line for a few seconds (empty = hidden): an error (default; role=alert) or a quiet success line. */
export function quiet(line: HTMLElement, text: string | null, tone: 'ok' | 'err' = 'err') {
  showLine(line, text, tone);
  clearTimeout(Number(line.dataset.t ?? 0));
  if (text) line.dataset.t = String(window.setTimeout(() => (line.textContent = ''), 8000));
}
