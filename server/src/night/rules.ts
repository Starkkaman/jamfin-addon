// Movie night rules (constants), ported from Jamfin's NightRules (core/.../movienight/NightGame.kt).

export const NightRules = {
  MAX_PLAYERS: 12,
  NAME_MAX: 20,
  /** Joins (and re-joins) a night accepts in total: a guard against a client stuck in a loop. */
  MAX_JOINS: 60,
  PICKS_DEFAULT: 2,
  PICKS_MIN: 1,
  PICKS_MAX: 5,
  /** No heartbeat for this long = away (not counted for "everyone voted" / "everyone picked"). */
  AWAY_MS: 45_000,
  /** In the lobby, a player away this long with no picks is dropped. */
  DROP_MS: 180_000,
  RESULTS_MS: 3_000,
  /** "Tied! Coin flip in 5". */
  COIN_MS: 5_000,
  /** "Next matchup in 6" (after a result). */
  NEXT_MS: 6_000,
  /** The bracket before the next matchup opens. */
  OPEN_MS: 5_000,
  /** How often presence is checked. */
  SWEEP_MS: 5_000,
  /** A guest link lives this long at most (or until the night ends). */
  GUEST_LINK_MS: 6 * 60 * 60 * 1000,
  /** Random theme: only themes with at least this many films in the tab. */
  RANDOM_MIN_FILMS: 8,
  /** Picks reveal: per-card stagger + flip + time to read, capped (NightReveal.durationMs). */
  REVEAL_STAGGER_MS: 70,
  REVEAL_FLIP_MS: 420,
  REVEAL_READ_MS: 1_800,
  REVEAL_MAX_MS: 6_000,
  /** Reactions per player: a bucket of BURST refilled one per EVERY_MS, at most ROOM_PER_S per second overall. */
  REACT_BURST: 4,
  REACT_EVERY_MS: 700,
  REACT_ROOM_PER_S: 16,
} as const;

/** How long the picks reveal runs for `films` cards. */
export function revealMs(films: number): number {
  const r = NightRules;
  return Math.min(r.REVEAL_STAGGER_MS * Math.max(0, films - 1) + r.REVEAL_FLIP_MS + r.REVEAL_READ_MS, r.REVEAL_MAX_MS);
}

/** Trimmed, control characters out, whitespace collapsed, at most NAME_MAX code points; null = nothing left. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const cut = Array.from(s).slice(0, NightRules.NAME_MAX).join('').trim();
  return cut || null;
}

/** A random source in [0, 1) (injectable for tests). */
export type Rng = () => number;

export function randInt(rng: Rng, n: number): number {
  return Math.min(n - 1, Math.floor(rng() * n));
}

export function shuffle<T>(xs: readonly T[], rng: Rng): T[] {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(rng, i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** A small seeded RNG (mulberry32) for tests and reproducible runs. */
export function seeded(seed: number): Rng {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
