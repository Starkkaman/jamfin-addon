// Test helpers for the night engine: a fake clock + timers, demo films (invented titles).
import type { FilmLite } from '../../src/night/filters.js';
import type { Timers } from '../../src/night/engine.js';

export class FakeTime implements Timers {
  now = 0;
  private seq = 0;
  private q = new Map<number, { at: number; fn: () => void }>();
  clock = () => this.now;
  set(ms: number, fn: () => void) {
    const id = ++this.seq;
    this.q.set(id, { at: this.now + Math.max(0, ms), fn });
    return id;
  }
  clear(h: unknown) {
    this.q.delete(h as number);
  }
  /** Runs every timer due within `ms`, in time order. */
  advance(ms: number) {
    const target = this.now + ms;
    for (;;) {
      let best: [number, { at: number; fn: () => void }] | null = null;
      for (const e of this.q) if (e[1].at <= target && (!best || e[1].at < best[1].at)) best = e;
      if (!best) break;
      this.q.delete(best[0]);
      this.now = best[1].at;
      best[1].fn();
    }
    this.now = target;
  }
}

export function film(n: number, over: Partial<FilmLite> = {}): FilmLite {
  return {
    id: `film-${n}`,
    title: `Demo Film ${n}`,
    year: 1990 + (n % 30),
    runtimeMin: 90 + (n % 5) * 10,
    officialRating: 'PG',
    communityScore: 7,
    genres: ['Comedy'],
    played: false,
    ...over,
  };
}
