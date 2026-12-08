import { describe, expect, it } from 'vitest';
import { NO_FILTERS, applyFilters, combine, fits } from '../../src/night/filters.js';
import { ladderAge, ratingAge } from '../../src/night/ratings.js';
import { ANYTHING, TABS, categoryTheme, genreTheme, inTab, randomTheme, searchThemes, themeList } from '../../src/night/themes.js';
import { seeded } from '../../src/night/rules.js';
import { film } from './fakes.js';

describe('night ratings', () => {
  it('maps the systems a library carries to ages', () => {
    expect(['G', 'PG', 'PG-13', 'R', 'NC-17'].map(ladderAge)).toEqual([0, 10, 13, 17, 18]);
    expect(ladderAge('Any')).toBeNull();
    const cases: [string | null, number | null][] = [
      ['TV-MA', 17], ['tv-14', 14], ['GB-15', 15], ['12A', 12], ['FSK-16', 16], ['FSK 12', 12], ['DE-6', 6],
      ['FR-TP', 0], ['NL-AL', 0], ['16+', 16], ['US-PG-13', 13], ['NR', null], ['Unrated', null], [null, null], ['', null],
    ];
    for (const [r, age] of cases) expect([r, ratingAge(r)]).toEqual([r, age]);
  });
});

describe('night filters', () => {
  it('max rating, unrated only when allowed', () => {
    const f = combine({}, { ...NO_FILTERS, maxRating: 'PG-13' });
    expect(fits(f, film(1, { officialRating: 'PG' }))).toBe(true);
    expect(fits(f, film(1, { officialRating: 'R' }))).toBe(false);
    expect(fits(f, film(1, { officialRating: null }))).toBe(false);
    expect(fits(combine({}, { ...NO_FILTERS, maxRating: 'PG-13', unratedOk: true }), film(1, { officialRating: null }))).toBe(true);
  });

  it('unwatched, max length (unknown runtime fits), years, score, genres', () => {
    const h = { ...NO_FILTERS, unwatchedOnly: true, maxMinutes: 120, fromYear: 1980, toYear: 1999, minScore: 6, genresIn: ['Comedy'], genresOut: ['Horror'] };
    const f = combine({}, h);
    const ok = film(1, { year: 1985, runtimeMin: 100, communityScore: 7, genres: ['comedy'] });
    expect(fits(f, ok)).toBe(true);
    expect(fits(f, { ...ok, played: true })).toBe(false);
    expect(fits(f, { ...ok, runtimeMin: 121 })).toBe(false);
    expect(fits(f, { ...ok, runtimeMin: null })).toBe(true);
    expect(fits(f, { ...ok, year: 2001 })).toBe(false);
    expect(fits(f, { ...ok, communityScore: null })).toBe(false);
    expect(fits(f, { ...ok, genres: ['Comedy', 'Horror'] })).toBe(false);
    expect(fits(f, { ...ok, genres: ['Drama'] })).toBe(false);
  });

  it("the host's genres are a second group on a genre theme", () => {
    const f = combine(genreTheme('Comedy').filter, { ...NO_FILTERS, genresIn: ['Family'] });
    expect(fits(f, film(1, { genres: ['Comedy'] }))).toBe(false);
    expect(fits(f, film(1, { genres: ['Comedy', 'Family'] }))).toBe(true);
  });

  it('applyFilters validates and keeps a genre in one list', () => {
    expect(applyFilters(NO_FILTERS, { maxRating: 'XX' as never })).toBeNull();
    expect(applyFilters(NO_FILTERS, { maxMinutes: 5 })).toBeNull();
    expect(applyFilters(NO_FILTERS, { fromYear: 2000, toYear: 1990 })).toBeNull();
    expect(applyFilters(NO_FILTERS, { maxRating: 'Any' as never })?.maxRating).toBeNull();
    const a = applyFilters(NO_FILTERS, { genresOut: ['Horror'] })!;
    expect(applyFilters(a, { genresIn: ['horror'] })).toMatchObject({ genresIn: ['horror'], genresOut: [] });
  });
});

describe('night themes', () => {
  it('Anything, categories, then genres A–Z; tabs and search', () => {
    const ts = themeList(['Drama', 'Comedy', 'comedy'], [
      { id: 'cosy', name: 'Cosy Evening', group: 'mood' },
      { id: 'old', name: 'Retired One', group: 'era', retired: true },
      { id: 'xmas', name: 'Winter Holidays', group: 'occasion' },
    ]);
    expect(ts.map((t) => t.id)).toEqual(['any', 'cat:cosy', 'cat:xmas', 'genre:Comedy', 'genre:Drama']);
    expect(ts[0]).toBe(ANYTHING);
    expect(ts.filter((t) => inTab(t, 'moods')).map((t) => t.id)).toEqual(['cat:cosy']);
    expect(ts.filter((t) => inTab(t, 'themes')).map((t) => t.id)).toEqual(['cat:xmas']);
    expect(ts.filter((t) => inTab(t, 'genres')).map((t) => t.id)).toEqual(['genre:Comedy', 'genre:Drama']);
    expect(TABS.map((t) => t.name)).toEqual(['All', 'Genres', 'Moods', 'Themes', 'Eras', 'Kids', 'World', 'Format']);
    expect(searchThemes(ts, 'winter').map((t) => t.id)).toEqual(['cat:xmas']);
    expect(fits(categoryTheme({ id: 'cosy', name: 'C' }).filter, film(1, { tags: ['cat:cosy'] }))).toBe(true);
  });

  it('Random picks only themes with at least 8 films in the tab', () => {
    const ts = themeList(['Comedy', 'Drama']);
    const counts = new Map([['genre:Comedy', 8], ['genre:Drama', 7], ['any', 100]]);
    for (let s = 0; s < 20; s++) expect(randomTheme(ts, 'genres', counts, seeded(s))?.id).toBe('genre:Comedy');
    expect(randomTheme(ts, 'moods', counts, seeded(1))).toBeNull();
  });
});
