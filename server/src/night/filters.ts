// What a pick must fit: the theme's filter plus the host's filters (port of Jamfin's ThemeFilter / NightFilters).
// Pure predicates over FilmLite.
import type { NightFilters, NightFilmView, NightMaxRating } from './protocol.js';
import { LADDER, ladderAge, ratingAge } from './ratings.js';

/** A film as the engine knows it (looked up from the picker's Jellyfin account). */
export interface FilmLite {
  id: string;
  title: string;
  year: number | null;
  runtimeMin: number | null;
  officialRating: string | null;
  /** Jellyfin CommunityRating (0..10). */
  communityScore: number | null;
  genres: string[];
  /** Played by the viewer whose account looked it up. */
  played?: boolean;
  /** Jellyfin tags (Categories plugin membership is the tag `cat:<id>`). */
  tags?: string[];
  overview?: string | null;
}

/** Every axis that is set must match (an empty axis matches anything); within an axis any value matches. */
export interface ThemeFilter {
  genres?: string[];
  notGenres?: string[];
  tags?: string[];
  items?: string[];
  /** Inclusive [from, to] ranges; an empty range (from > to) lets nothing in. */
  years?: [number, number][];
  unwatched?: boolean;
  /** A second any-of genre group (the host's include list when the theme has genres of its own). */
  genresAlso?: string[];
  maxAge?: number | null;
  unratedOk?: boolean;
  minScore?: number | null;
  /** Unknown runtime = in. */
  maxMinutes?: number | null;
}

export const NO_FILTERS: NightFilters = {
  maxRating: null,
  unratedOk: false,
  fromYear: null,
  toYear: null,
  maxMinutes: null,
  unwatchedOnly: false,
  minScore: null,
  genresIn: [],
  genresOut: [],
};

export const YEAR_MIN = 1880;
export const YEAR_MAX = 2100;
export const MINUTES_MIN = 30;
export const MINUTES_MAX = 600;
export const GENRE_MAX = 60;

const low = (xs: readonly string[] | undefined) => new Set((xs ?? []).map((g) => g.toLowerCase()));

export function fits(f: ThemeFilter, film: FilmLite): boolean {
  if (f.items?.length && !f.items.includes(film.id)) return false;
  if (f.years?.length && !f.years.some(([a, b]) => film.year !== null && film.year >= a && film.year <= b)) return false;
  if (f.unwatched && film.played) return false;
  const g = low(film.genres);
  if (f.genres?.length && !f.genres.some((x) => g.has(x.toLowerCase()))) return false;
  if (f.genresAlso?.length && !f.genresAlso.some((x) => g.has(x.toLowerCase()))) return false;
  if (f.notGenres?.some((x) => g.has(x.toLowerCase()))) return false;
  if (f.tags?.length) {
    const t = low(film.tags);
    if (!f.tags.some((x) => t.has(x.toLowerCase()))) return false;
  }
  if (f.maxAge !== null && f.maxAge !== undefined) {
    const age = ratingAge(film.officialRating);
    if (age === null ? !f.unratedOk : age > f.maxAge) return false;
  }
  if (f.minScore !== null && f.minScore !== undefined && (film.communityScore === null || film.communityScore < f.minScore)) return false;
  if (f.maxMinutes !== null && f.maxMinutes !== undefined && film.runtimeMin !== null && film.runtimeMin > f.maxMinutes) return false;
  return true;
}

export function isEmptyFilters(h: NightFilters): boolean {
  return (
    h.maxRating === null && h.fromYear === null && h.toYear === null && h.maxMinutes === null && !h.unwatchedOnly &&
    h.minScore === null && h.genresIn.length === 0 && h.genresOut.length === 0
  );
}

/** The theme filter with the host's filters on top (ThemeFilter.and). */
export function combine(t: ThemeFilter, h: NightFilters): ThemeFilter {
  if (isEmptyFilters(h)) return t;
  const hasYears = h.fromYear !== null || h.toYear !== null;
  const yr: [number, number] = [h.fromYear ?? YEAR_MIN, h.toYear ?? YEAR_MAX];
  let years = t.years;
  if (hasYears) {
    if (!years?.length) years = [yr];
    else {
      const cut = years.map(([a, b]): [number, number] => [Math.max(a, yr[0]), Math.min(b, yr[1])]).filter(([a, b]) => a <= b);
      years = cut.length ? cut : [[1, 0]];
    }
  }
  const themeGenres = t.genres?.length ? t.genres : null;
  return {
    ...t,
    genres: themeGenres ?? h.genresIn,
    genresAlso: themeGenres ? [...(t.genresAlso ?? []), ...h.genresIn] : t.genresAlso,
    notGenres: [...(t.notGenres ?? []), ...h.genresOut],
    years,
    unwatched: Boolean(t.unwatched || h.unwatchedOnly),
    maxAge: h.maxRating !== null ? ladderAge(h.maxRating) : t.maxAge,
    unratedOk: h.maxRating !== null ? h.unratedOk : t.unratedOk,
    minScore: h.minScore ?? t.minScore,
    maxMinutes: h.maxMinutes ?? t.maxMinutes,
  };
}

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isGenre = (v: unknown): v is string =>
  // eslint-disable-next-line no-control-regex
  typeof v === 'string' && v.trim().length > 0 && v.length <= GENRE_MAX && !/[\u0000-\u001f\u007f]/.test(v);

/** Applies a partial change from the host; null = a bad value (nothing changes). */
export function applyFilters(cur: NightFilters, p: Partial<NightFilters>): NightFilters | null {
  if (!p || typeof p !== 'object') return null;
  const n: NightFilters = { ...cur, genresIn: [...cur.genresIn], genresOut: [...cur.genresOut] };
  if ('maxRating' in p) {
    if (p.maxRating === null || (p.maxRating as string) === 'Any') n.maxRating = null;
    else {
      const l = LADDER.find((x) => x.toLowerCase() === String(p.maxRating).toLowerCase());
      if (!l) return null;
      n.maxRating = l as NightMaxRating;
    }
  }
  if ('unratedOk' in p) { if (typeof p.unratedOk !== 'boolean') return null; n.unratedOk = p.unratedOk; }
  if ('unwatchedOnly' in p) { if (typeof p.unwatchedOnly !== 'boolean') return null; n.unwatchedOnly = p.unwatchedOnly; }
  if ('fromYear' in p) { if (p.fromYear !== null && !isInt(p.fromYear, YEAR_MIN, YEAR_MAX)) return null; n.fromYear = p.fromYear ?? null; }
  if ('toYear' in p) { if (p.toYear !== null && !isInt(p.toYear, YEAR_MIN, YEAR_MAX)) return null; n.toYear = p.toYear ?? null; }
  if (n.fromYear !== null && n.toYear !== null && n.fromYear > n.toYear) return null;
  if ('maxMinutes' in p) { if (p.maxMinutes !== null && !isInt(p.maxMinutes, MINUTES_MIN, MINUTES_MAX)) return null; n.maxMinutes = p.maxMinutes ?? null; }
  if ('minScore' in p) { if (p.minScore !== null && !isInt(p.minScore, 1, 9)) return null; n.minScore = p.minScore ?? null; }
  for (const k of ['genresIn', 'genresOut'] as const) {
    if (k in p) {
      const v = p[k];
      if (!Array.isArray(v) || v.length > 50 || !v.every(isGenre)) return null;
      n[k] = [...new Set(v.map((g) => g.trim()))];
    }
  }
  // A genre is either in or out.
  const outs = low(n.genresOut);
  if ('genresIn' in p) n.genresOut = n.genresOut.filter((g) => !low(n.genresIn).has(g.toLowerCase()));
  else n.genresIn = n.genresIn.filter((g) => !outs.has(g.toLowerCase()));
  return n;
}

export function filmView(f: FilmLite): NightFilmView {
  return {
    id: f.id,
    title: f.title,
    year: f.year,
    runtimeMin: f.runtimeMin,
    officialRating: f.officialRating,
    communityScore: f.communityScore,
    genres: f.genres,
    overview: f.overview ?? null,
  };
}
