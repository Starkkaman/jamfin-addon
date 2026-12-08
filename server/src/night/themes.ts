// Movie night themes (port of Jamfin's NightThemes): Anything, plain Jellyfin genres and Categories plugin themes,
// the picker's tabs, search and Random. Pure functions over given lists (fetching is the caller's).
import type { NightThemeView } from './protocol.js';
import type { FilmLite, ThemeFilter } from './filters.js';
import { NightRules, randInt, type Rng } from './rules.js';

export interface NightTheme extends NightThemeView {
  filter: ThemeFilter;
  description: string;
}

/** A Categories plugin category (later task fetches them). */
export interface Category {
  id: string;
  name: string;
  description?: string;
  /** "mood", "genre-mix", "kids", "occasion", "origin", "era", "acclaim", "franchise", "format"; null = none. */
  group?: string | null;
  retired?: boolean;
}

export const ANYTHING: NightTheme = { id: 'any', name: 'Anything', kind: 'any', group: null, filter: {}, description: 'Any film in the library.' };

export function genreTheme(genre: string): NightTheme {
  return { id: `genre:${genre}`, name: genre, kind: 'genre', group: null, filter: { genres: [genre] }, description: `${genre} films only.` };
}

/** The Jellyfin tag that marks a category's films. */
export const categoryTag = (id: string) => `cat:${id}`;

export function categoryTheme(c: Category): NightTheme {
  return {
    id: categoryTag(c.id),
    name: c.name,
    kind: 'category',
    group: c.group?.trim().toLowerCase() || null,
    filter: { tags: [categoryTag(c.id)] },
    description: c.description?.trim() || `Films in ${c.name}.`,
  };
}

/** Anything, then the categories (not retired, one per id), then the plain genres (one per name, A–Z). */
export function themeList(genres: readonly string[], categories: readonly Category[] = []): NightTheme[] {
  const seen = new Set<string>();
  const out: NightTheme[] = [ANYTHING];
  for (const c of categories) {
    if (c.retired || seen.has(`c:${c.id.toLowerCase()}`)) continue;
    seen.add(`c:${c.id.toLowerCase()}`);
    out.push(categoryTheme(c));
  }
  const byKey = new Map<string, string>();
  for (const g of genres) if (g.trim() && !byKey.has(g.trim().toLowerCase())) byKey.set(g.trim().toLowerCase(), g.trim());
  const gs = [...byKey.values()];
  gs.sort((a, b) => a.localeCompare(b));
  for (const g of gs) out.push(genreTheme(g));
  return out;
}

export function findTheme(themes: readonly NightTheme[], id: string): NightTheme | null {
  return themes.find((t) => t.id === id) ?? null;
}

/** Tabs and the category groups each holds; Genres also holds the plain genres. */
export const TABS = [
  { id: 'all', name: 'All', groups: [] as string[] },
  { id: 'genres', name: 'Genres', groups: ['genre-mix'] },
  { id: 'moods', name: 'Moods', groups: ['mood'] },
  { id: 'themes', name: 'Themes', groups: ['occasion', 'acclaim', 'franchise'] },
  { id: 'eras', name: 'Eras', groups: ['era'] },
  { id: 'kids', name: 'Kids', groups: ['kids'] },
  { id: 'world', name: 'World', groups: ['origin'] },
  { id: 'format', name: 'Format', groups: ['format'] },
] as const;
export type TabId = (typeof TABS)[number]['id'];

export function inTab(t: NightTheme, tab: TabId): boolean {
  if (tab === 'all') return true;
  if (t.kind === 'genre') return tab === 'genres';
  if (t.kind !== 'category' || !t.group) return false;
  return (TABS.find((x) => x.id === tab)?.groups as readonly string[] | undefined)?.includes(t.group) ?? false;
}

/** Search across all themes: every word must appear in the name, description or group. */
export function searchThemes(themes: readonly NightTheme[], query: string): NightTheme[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return themes.slice();
  return themes.filter((t) => {
    const hay = [t.name, t.description, t.group ?? '', ...(t.filter.genres ?? [])].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Random: a theme in the tab with at least RANDOM_MIN_FILMS films (counts by theme id); null = none qualifies. */
export function randomTheme(themes: readonly NightTheme[], tab: TabId, counts: ReadonlyMap<string, number>, rng: Rng): NightTheme | null {
  const ok = themes.filter((t) => t.kind !== 'any' && inTab(t, tab) && (counts.get(t.id) ?? 0) >= NightRules.RANDOM_MIN_FILMS);
  return ok.length ? ok[randInt(rng, ok.length)]! : null;
}

/** Counts films per theme over a film list (for Random when the caller has the list). */
export function countByTheme(themes: readonly NightTheme[], films: readonly FilmLite[], fitsFn: (f: ThemeFilter, x: FilmLite) => boolean): Map<string, number> {
  return new Map(themes.map((t) => [t.id, films.filter((f) => fitsFn(t.filter, f)).length]));
}
