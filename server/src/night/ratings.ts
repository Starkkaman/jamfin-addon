// Age-rating ladder (port of Jamfin's NightRatings): every rating string maps to an age; unknown = unrated (null).

/** The labels the host picks from, youngest first ("Any" = no limit = null). */
export const LADDER = ['G', 'PG', 'PG-13', 'R', 'NC-17'] as const;
export type LadderLabel = (typeof LADDER)[number];

const LADDER_AGES: Record<string, number> = { G: 0, PG: 10, 'PG-13': 13, R: 17, 'NC-17': 18 };

const KNOWN: Map<string, number> = (() => {
  const m = new Map<string, number>(Object.entries(LADDER_AGES));
  const put = (k: string, v: number) => m.set(k, v);
  const putIfAbsent = (k: string, v: number) => { if (!m.has(k)) m.set(k, v); };
  // US TV.
  Object.entries({ 'TV-Y': 0, 'TV-G': 0, 'TV-Y7': 7, 'TV-Y7-FV': 7, 'TV-PG': 10, 'TV-14': 14, 'TV-MA': 17 }).forEach(([k, v]) => put(k, v));
  // UK (BBFC), with and without the country prefix.
  Object.entries({ U: 0, UC: 0, PG: 10, '12': 12, '12A': 12, '15': 15, '18': 18, R18: 18 }).forEach(([k, v]) => {
    putIfAbsent(k, v);
    put(`GB-${k}`, v);
    put(`UK-${k}`, v);
  });
  // Germany (FSK), France, the Netherlands (Kijkwijzer).
  [0, 6, 12, 16, 18].forEach((a) => { put(`FSK-${a}`, a); put(`FSK ${a}`, a); put(`DE-${a}`, a); });
  put('FR-U', 0);
  put('FR-TP', 0);
  [10, 12, 16, 18].forEach((a) => put(`FR-${a}`, a));
  put('NL-AL', 0);
  [6, 9, 12, 14, 16, 18].forEach((a) => put(`NL-${a}`, a));
  // Bare ages.
  [0, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 18].forEach((a) => putIfAbsent(String(a), a));
  return m;
})();

const PREFIXED = /^[A-Z]{2}[-: ](.+)$/;
const FSK = /^FSK[- ]?(\d{1,2})$/;
const BARE = /^(\d{1,2})\+?$/;

/** The age of a ladder label (null = not on the ladder, e.g. "Any"). */
export function ladderAge(label: string | null | undefined): number | null {
  if (!label) return null;
  return LADDER_AGES[label.trim().toUpperCase()] ?? null;
}

function capped(s: string | undefined): number | null {
  if (s === undefined) return null;
  const n = Number(s);
  return n <= 21 ? n : null;
}

/** The age a rating string stands for; null = unrated or unknown. */
export function ratingAge(rating: string | null | undefined): number | null {
  const r = rating?.trim().toUpperCase();
  if (!r) return null;
  const k = KNOWN.get(r);
  if (k !== undefined) return k;
  const f = FSK.exec(r);
  if (f) return capped(f[1]);
  const b = BARE.exec(r);
  if (b) return capped(b[1]);
  const rest = PREFIXED.exec(r)?.[1];
  if (rest === undefined) return null;
  const k2 = KNOWN.get(rest);
  if (k2 !== undefined) return k2;
  const b2 = BARE.exec(rest);
  return b2 ? capped(b2[1]) : null;
}

/** Every known rating string at or under maxAge (for Jellyfin's OfficialRatings filter). */
export function allowedRatings(maxAge: number): string[] {
  return [...KNOWN.entries()].filter(([, a]) => a <= maxAge).map(([k]) => k).sort();
}
