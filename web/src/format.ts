// Text formats: clocks, runtimes, meta lines.
import type { LibraryItem } from './types';

/** 1:02:40 / 31:12 */
export function clock(s: number | null | undefined): string {
  const t = Math.max(0, Math.floor(s ?? 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** 1H 26M / 48M */
export function runtime(s: number | null | undefined): string {
  if (!s) return '';
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}H ${String(m % 60).padStart(2, '0')}M` : `${m}M`;
}

/** Minutes left: "62 MIN LEFT" */
export function left(it: LibraryItem): string {
  if (!it.runtime) return '';
  const m = Math.max(1, Math.round((it.runtime - it.positionS) / 60));
  return `${m} MIN LEFT`;
}

/** Episode label: S1 · E2 */
export function episodeCode(it: LibraryItem): string {
  const s = it.seasonIndex ?? null;
  const e = it.index ?? null;
  return [s !== null ? `S${s}` : '', e !== null ? `E${e}` : ''].filter(Boolean).join(' · ');
}

/** Grid meta under a poster: year · runtime (films), unwatched count (shows). */
export function cardMeta(it: LibraryItem): string {
  if (it.type === 'series') return [it.year ?? '', it.unwatchedCount ? `${it.unwatchedCount} NEW` : ''].filter(Boolean).join(' · ');
  if (it.type === 'boxset') return it.unwatchedCount ? `${it.unwatchedCount} UNWATCHED` : 'COLLECTION';
  if (it.type === 'episode') return episodeCode(it);
  return [it.year ?? '', runtime(it.runtime)].filter(Boolean).join(' · ');
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
