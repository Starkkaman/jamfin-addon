import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  LibraryDetail,
  LibraryHome,
  LibraryItemsResult,
  LibraryLetters,
  LibrarySearchResult,
  LibraryView,
} from '../src/library-types.js';
import { GUEST_KEY } from '../src/store.js';
import { ingressRequest, type IngressRequestOptions, type IngressResponse } from '../../test/fake-ha/src/ingress.js';
import { hexId, type DemoItem } from '../../test/fake-jellyfin/src/library.js';
import { makeTrailer } from '../../test/fake-jellyfin/src/media.js';
import { ADA, BRAM, CLEO, link, startStack, type Stack } from './helpers.js';

const FILMS_VIEW = hexId('view:movies');
const SHOWS_VIEW = hexId('view:shows');
const COLLECTIONS_VIEW = hexId('view:collections');

describe('library API', () => {
  let s: Stack;
  const tokens: string[] = [];
  const responses: IngressResponse[] = [];
  const req = async (path: string, opts: IngressRequestOptions = {}) => {
    const r = await ingressRequest(s.url(path), { user: ADA, ...opts });
    responses.push(r);
    return r;
  };
  const getJson = async <T>(path: string, opts: IngressRequestOptions = {}) => {
    const r = await req(path, opts);
    expect(r.status, `${path}: ${r.text()}`).toBe(200);
    return r.json<T>();
  };
  const items = () => [...s.jf.library.items.values()];
  const byName = (name: string) => items().find((i) => i.Name === name)!;
  const films = () => items().filter((i) => i.Type === 'Movie');
  const lastJf = (pred: (path: string) => boolean) => s.jf.requests.filter((r) => pred(r.path)).at(-1)!;

  beforeAll(async () => {
    s = await startStack();
    tokens.push(await link(s, ADA.id, 'Ada'), await link(s, BRAM.id, 'Bram'));
  });
  afterAll(async () => {
    await s.close();
  });

  it('unlinked users without a guest account get 403 not_linked everywhere', async () => {
    const film = byName('The Lantern Keeper');
    for (const path of ['/api/library/views', '/api/library/items', '/api/library/letters', '/api/library/search?q=x', '/api/library/home', `/api/library/item/${film.Id}`, `/api/trailer/${film.localTrailerIds[0]}`]) {
      const r = await req(path, { user: CLEO });
      expect(r.status, path).toBe(403);
      expect(r.json()).toEqual({ error: 'not_linked' });
    }
    const r = await req(`/api/library/item/${film.Id}/played`, { user: CLEO, method: 'POST', body: '{"watched":true}', headers: { 'content-type': 'application/json' } });
    expect(r.status).toBe(403);
    expect((await req('/api/library/views', { user: null })).status).toBe(401);
    expect((await req('/api/library/nope')).status).toBe(404);
    expect((await req('/api/library/views', { method: 'POST' })).status).toBe(405);
  });

  it('views: kind, item count, image through /art, with the user token', async () => {
    const { views } = await getJson<{ views: LibraryView[] }>('/api/library/views');
    expect(views.map((v) => [v.id, v.name, v.kind, v.count])).toEqual([
      [FILMS_VIEW, 'Films', 'movies', films().length],
      [SHOWS_VIEW, 'Shows', 'tvshows', 2],
      [COLLECTIONS_VIEW, 'Collections', 'boxsets', 3],
    ]);
    expect(views[0]!.image).toMatch(new RegExp(`^art/${FILMS_VIEW}/Primary\\?tag=[0-9a-f]{16}$`));
    const sent = lastJf((p) => p === '/UserViews');
    expect(sent.auth.Token).toBe(tokens[0]);
    expect(sent.auth.Device).toBe('Ada');
  });

  it('items: default sort, paging, total; fields mapped', async () => {
    const page1 = await getJson<LibraryItemsResult>(`/api/library/items?parent=${FILMS_VIEW}&limit=10`);
    expect(page1.total).toBe(films().length);
    expect(page1.start).toBe(0);
    expect(page1.items).toHaveLength(10);
    const page2 = await getJson<LibraryItemsResult>(`/api/library/items?parent=${FILMS_VIEW}&limit=10&start=10`);
    expect(page2.start).toBe(10);
    const sortNames = films()
      .map((f) => f.SortName.toLowerCase())
      .sort();
    expect([...page1.items, ...page2.items].map((i) => byName(i.name).SortName.toLowerCase())).toEqual(sortNames.slice(0, 20));
    const lantern = (await getJson<LibraryItemsResult>(`/api/library/items?parent=${FILMS_VIEW}&letter=L`)).items.find((i) => i.name === 'The Lantern Keeper')!;
    expect(lantern).toMatchObject({ type: 'movie', year: 2019, runtime: 104 * 60, rating: 'PG', communityRating: 7.4, watched: false, positionS: 42 * 60 });
    expect(lantern.progress).toBeCloseTo(42 / 104, 2);
    expect(lantern.imageTags.Primary).toMatch(/^[0-9a-f]{16}$/);
    expect(lantern.images.primary).toBe(`art/${lantern.id}/Primary?tag=${lantern.imageTags.Primary}`);
    expect(lantern.images.backdrop).toMatch(/^art\/[0-9a-f]{32}\/Backdrop\?tag=/);
    const sent = lastJf((p) => p === '/Items');
    expect(sent.query).toMatchObject({ parentId: FILMS_VIEW, recursive: 'true', includeItemTypes: 'Movie', sortBy: 'SortName', sortOrder: 'Ascending', nameStartsWith: 'L' });
    expect(sent.query.fields).not.toContain('MediaStreams');
  });

  it('items: sorts map to Jellyfin sort fields', async () => {
    const first = async (q: string) => (await getJson<LibraryItemsResult>(`/api/library/items?parent=${FILMS_VIEW}&limit=1&${q}`)).items[0]!.name;
    const max = <K extends keyof DemoItem>(k: K, dir = 1) => [...films()].sort((a, b) => dir * ((b[k] as number) - (a[k] as number)))[0]!.Name;
    expect(await first('sort=added')).toBe([...films()].sort((a, b) => b.DateCreated.localeCompare(a.DateCreated))[0]!.Name);
    expect(lastJf((p) => p === '/Items').query).toMatchObject({ sortBy: 'DateCreated,SortName', sortOrder: 'Descending' });
    expect(await first('sort=year&order=asc')).toBe(max('ProductionYear', -1));
    expect(lastJf((p) => p === '/Items').query).toMatchObject({ sortBy: 'ProductionYear,PremiereDate,SortName', sortOrder: 'Ascending' });
    expect(await first('sort=rating')).toBe(max('CommunityRating'));
    expect(await first('sort=runtime')).toBe(max('RunTimeTicks', -1));
    expect(lastJf((p) => p === '/Items').query).toMatchObject({ sortBy: 'Runtime,SortName', sortOrder: 'Ascending' });
    const bad = await req(`/api/library/items?sort=random`);
    expect(bad.status).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'bad_request' });
  });

  it('items: filters (unwatched, 4K, HDR), genre, decade, tag, letters incl. #', async () => {
    const list = (q: string) => getJson<LibraryItemsResult>(`/api/library/items?parent=${FILMS_VIEW}&limit=200&${q}`);
    expect((await list('filters=unwatched')).total).toBe(films().length - 2); // Ada has watched two films
    expect(lastJf((p) => p === '/Items').query.filters).toBe('IsUnplayed');
    const uhd = await list('filters=4k');
    expect(lastJf((p) => p === '/Items').query.is4K).toBe('true');
    expect(uhd.items.map((i) => i.name).sort()).toEqual(films().filter((f) => f.Width === 3840).map((f) => f.Name).sort());
    const hdr = await list('filters=hdr,4k');
    const expectedHdr = films().filter((f) => f.MediaStreams?.some((m) => m.Type === 'Video' && m.VideoRange === 'HDR'));
    expect(expectedHdr.length).toBeGreaterThan(1);
    expect(hdr.total).toBe(expectedHdr.length);
    expect(hdr.items.map((i) => i.name).sort()).toEqual(expectedHdr.map((f) => f.Name).sort());
    expect(lastJf((p) => p === '/Items').query.fields).toContain('MediaStreams');
    const hdrPage = await getJson<LibraryItemsResult>(`/api/library/items?parent=${FILMS_VIEW}&filters=hdr&limit=2&start=1`);
    expect(hdrPage).toMatchObject({ total: expectedHdr.length, start: 1 });
    expect(hdrPage.items.map((i) => i.name)).toEqual(hdr.items.slice(1, 3).map((i) => i.name));

    expect((await list('genre=Horror')).items.every((i) => byName(i.name).Genres.includes('Horror'))).toBe(true);
    const nineties = await list('decade=1990');
    expect(nineties.total).toBe(films().filter((f) => f.ProductionYear! >= 1990 && f.ProductionYear! <= 1999).length);
    expect(nineties.items.every((i) => i.year! >= 1990 && i.year! <= 1999)).toBe(true);
    expect((await list('tag=Blu-ray')).total).toBe(films().filter((f) => f.Tags.includes('Blu-ray')).length);
    const hash = await list('letter=%23');
    expect(hash.items.map((i) => i.name)).toEqual(['1001 Teaspoons of Thunder']);
    expect(lastJf((p) => p === '/Items').query.nameLessThan).toBe('A');
    const t = await list('letter=t');
    expect(t.items.length).toBeGreaterThan(0);
    expect(t.items.every((i) => byName(i.name).SortName.toUpperCase().startsWith('T'))).toBe(true);
    // Shows library: series by default; a series parent with type=episode lists its episodes.
    expect((await getJson<LibraryItemsResult>(`/api/library/items?parent=${SHOWS_VIEW}`)).items.map((i) => i.type)).toEqual(['series', 'series']);
    const series = byName('The Quiet Observatory');
    expect((await getJson<LibraryItemsResult>(`/api/library/items?parent=${series.Id}&type=episode`)).total).toBe(6);
  });

  it('letters: which of # and A–Z have items', async () => {
    const r = await getJson<LibraryLetters>(`/api/library/letters?parent=${FILMS_VIEW}`);
    const expected = new Set(films().map((f) => (/^[a-z]/i.test(f.SortName) ? f.SortName[0]!.toUpperCase() : '#')));
    expect(r.letters).toEqual(['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter((l) => expected.has(l)));
    expect(r.letters).toContain('#');
    expect(Object.values(r.counts).reduce((a, b) => a + b, 0)).toBe(films().length);
    const hdr = await getJson<LibraryLetters>(`/api/library/letters?parent=${FILMS_VIEW}&filters=hdr`);
    expect(Object.values(hdr.counts).reduce((a, b) => a + b, 0)).toBe(films().filter((f) => f.MediaStreams?.some((m) => m.VideoRange === 'HDR')).length);
  });

  it('search: grouped films / shows / episodes / people', async () => {
    const r = await getJson<LibrarySearchResult>('/api/library/search?q=lantern');
    expect(r.films.map((i) => i.name)).toContain('The Lantern Keeper');
    expect(r.shows).toEqual([]);
    const shows = await getJson<LibrarySearchResult>('/api/library/search?q=observatory');
    expect(shows.shows.map((i) => i.name)).toEqual(['The Quiet Observatory']);
    const eps = await getJson<LibrarySearchResult>('/api/library/search?q=episode%202&types=episodes');
    expect(eps.episodes.length).toBeGreaterThan(0);
    expect(eps.episodes[0]).toMatchObject({ type: 'episode' });
    expect(eps.episodes[0]!.seriesName).toBeTruthy();
    const person = s.jf.library.people[0]!;
    const ppl = await getJson<LibrarySearchResult>(`/api/library/search?q=${encodeURIComponent(person.Name.split(' ')[1]!)}&types=people`);
    expect(ppl.people.map((x) => x.name)).toContain(person.Name);
    expect(ppl.people.find((x) => x.id === person.Id)!.image).toBe(`art/${person.Id}/Primary?tag=${person.PrimaryImageTag}`);
    expect(ppl.films).toEqual([]);
    expect(await getJson<LibrarySearchResult>('/api/library/search?q=')).toEqual({ q: '', films: [], shows: [], episodes: [], people: [] });
    expect((await req('/api/library/search?q=x&types=songs')).status).toBe(400);
  });

  it('home: continue watching, next up, recently added per library, collections; cached', async () => {
    const before = s.jf.requests.filter((r) => r.path === '/UserItems/Resume').length;
    const home = await getJson<LibraryHome>('/api/library/home');
    expect(home.continueWatching.map((i) => i.name)).toEqual(['Under the Salt Moon', 'The Lantern Keeper']);
    expect(home.continueWatching.every((i) => i.progress > 0)).toBe(true);
    expect(home.nextUp.map((i) => [i.seriesName, i.name])).toEqual([['Neighbours of Fennick Lane', 'Episode 3 of season 1']]);
    expect(home.recentlyAdded.map((r) => [r.library.name, r.library.kind])).toEqual([
      ['Films', 'movies'],
      ['Shows', 'tvshows'],
    ]);
    expect(home.recentlyAdded[0]!.items[0]!.name).toBe([...films()].sort((a, b) => b.DateCreated.localeCompare(a.DateCreated))[0]!.Name);
    expect(home.collections.map((c) => c.name)).toEqual(['Harbour Tales', 'Lantern & Clockwork', 'Winter Evenings']);
    expect(home.collections[0]!.type).toBe('boxset');
    await getJson<LibraryHome>('/api/library/home');
    expect(s.jf.requests.filter((r) => r.path === '/UserItems/Resume').length).toBe(before + 1);
    // Per user: Bram's home is his own.
    const bram = await getJson<LibraryHome>('/api/library/home', { user: BRAM });
    expect(bram.continueWatching.map((i) => i.name)).toEqual(['Episode 1 of season 1', 'Glass Mountains, Green Rain']);
  });

  it('item detail: film with people, streams, chapters, resume, trailers, similar', async () => {
    const lantern = byName('The Lantern Keeper');
    const d = await getJson<LibraryDetail>(`/api/library/item/${lantern.Id}`);
    expect(d).toMatchObject({ id: lantern.Id, name: 'The Lantern Keeper', type: 'movie', year: 2019, runtime: 104 * 60, positionS: 42 * 60, watched: false, favorite: true });
    expect(d.overview).toContain('invented');
    expect(d.genres).toEqual(['Drama', 'Mystery']);
    expect(d.studios).toEqual(['Pellbrook Pictures']);
    expect(d.people.length).toBeGreaterThan(0);
    expect(d.people[0]).toMatchObject({ kind: 'Director' });
    expect(d.media!.video).toMatchObject({ resolution: '4K', range: 'Dolby Vision', codec: 'HEVC', label: '4K · Dolby Vision · HEVC' });
    expect(d.media!.audio.map((a) => a.label)).toEqual(['English · DTS-HD MA 5.1', 'French · Dolby Digital 5.1']);
    expect(d.media!.subtitles.map((x) => x.label)).toEqual(['English · SRT', 'English · PGS · SDH', 'French · SRT · Forced']);
    expect(d.chapters.length).toBe(lantern.Chapters!.length);
    expect(d.chapters[0]).toEqual({ name: 'Opening', start: 0 });
    expect(d.chapters[1]!.start).toBe(Math.round((104 * 60) / lantern.Chapters!.length));
    expect(d.trailers.local).toEqual([{ id: lantern.localTrailerIds[0], name: 'The Lantern Keeper (trailer)', durationS: 3 }]);
    expect(d.trailers.remote).toEqual([]);
    expect(d.similar!.length).toBeGreaterThan(0);
    expect(d.similar!.some((x) => x.id === lantern.Id)).toBe(false);
    // Top 10 people only.
    const crowded = films().find((f) => (f.People?.length ?? 0) > 10)!;
    expect((await getJson<LibraryDetail>(`/api/library/item/${crowded.Id}`)).people).toHaveLength(10);
    const withRemote = films().find((f) => f.RemoteTrailers.length)!;
    expect((await getJson<LibraryDetail>(`/api/library/item/${withRemote.Id}`)).trailers.remote[0]!.url).toMatch(/^https:\/\/www\.youtube\.com\//);
    expect((await req(`/api/library/item/${'0'.repeat(32)}`)).status).toBe(404);
    expect((await req(`/api/library/item/bad%2F..`)).status).toBe(404);
  });

  it('item detail: series seasons + next up, season episodes with progress, collection films', async () => {
    const observatory = byName('The Quiet Observatory');
    const series = await getJson<LibraryDetail>(`/api/library/item/${observatory.Id}`, { user: BRAM });
    expect(series.type).toBe('series');
    expect(series.seasons!.map((x) => [x.name, x.index])).toEqual([
      ['Season 1', 1],
      ['Season 2', 2],
    ]);
    expect(series.media).toBeNull();
    const season1 = series.seasons![0]!;
    const season = await getJson<LibraryDetail>(`/api/library/item/${season1.id}`, { user: BRAM });
    expect(season.episodes!.map((e) => e.index)).toEqual([1, 2, 3]);
    expect(season.episodes![0]!.progress).toBeCloseTo(30 / 48, 2);
    expect(season.episodes![0]!.overview).toContain('invented');
    const fennick = byName('Neighbours of Fennick Lane');
    const ada = await getJson<LibraryDetail>(`/api/library/item/${fennick.Id}`);
    expect(ada.nextUp).toMatchObject({ name: 'Episode 3 of season 1', index: 3, seasonIndex: 1 });
    const ep = await getJson<LibraryDetail>(`/api/library/item/${hexId('episode:Neighbours of Fennick Lane:1:3')}`);
    expect(ep).toMatchObject({ type: 'episode', seriesName: 'Neighbours of Fennick Lane', index: 3, seasonIndex: 1 });
    expect(ep.media!.audio[0]!.label).toBe('English · Dolby Digital+ 5.1');
    // Not started: Jellyfin's next up is empty, so the first episode the account hasn't watched.
    const fresh = await getJson<LibraryDetail>(`/api/library/item/${observatory.Id}`);
    expect(fresh.nextUp).toMatchObject({ name: 'Episode 1 of season 1', index: 1, seasonIndex: 1, positionS: 0, watched: false });
    // Started (a resume point, nothing finished): that episode with its position.
    expect(series.nextUp).toMatchObject({ index: 1, seasonIndex: 1 });
    expect(series.nextUp!.positionS).toBeGreaterThan(0);
    const harbour = byName('Harbour Tales');
    const box = await getJson<LibraryDetail>(`/api/library/item/${harbour.Id}`);
    expect(box.children!.map((c) => c.id).sort()).toEqual([...harbour.childIds].sort());
  });

  it('played toggle: marks / unmarks for the user and busts their cache', async () => {
    const lantern = byName('The Lantern Keeper');
    const post = (watched: unknown, user = ADA) =>
      req(`/api/library/item/${lantern.Id}/played`, { user, method: 'POST', body: JSON.stringify({ watched }), headers: { 'content-type': 'application/json' } });
    const home1 = await getJson<LibraryHome>('/api/library/home');
    expect(home1.continueWatching.map((i) => i.id)).toContain(lantern.Id);
    expect(s.app.library.cachedEntries(s.jf.userByName('Ada')!.Id)).toBeGreaterThan(0);
    const r = await post(true);
    expect(r.status).toBe(200);
    expect(r.json()).toEqual({ id: lantern.Id, watched: true });
    expect(lastJf((p) => p.startsWith('/UserPlayedItems/'))).toMatchObject({ method: 'POST', path: `/UserPlayedItems/${lantern.Id}` });
    expect(s.app.library.cachedEntries(s.jf.userByName('Ada')!.Id)).toBe(0);
    const home2 = await getJson<LibraryHome>('/api/library/home');
    expect(home2.continueWatching.map((i) => i.id)).not.toContain(lantern.Id);
    expect((await getJson<LibraryDetail>(`/api/library/item/${lantern.Id}`)).watched).toBe(true);
    // Bram's view is untouched.
    expect((await getJson<LibraryDetail>(`/api/library/item/${lantern.Id}`, { user: BRAM })).watched).toBe(false);
    expect((await post(false)).json()).toEqual({ id: lantern.Id, watched: false });
    expect(lastJf((p) => p.startsWith('/UserPlayedItems/')).method).toBe('DELETE');
    expect((await getJson<LibraryDetail>(`/api/library/item/${lantern.Id}`)).watched).toBe(false);
    expect((await post('yes')).status).toBe(400);
    expect((await req(`/api/library/item/${lantern.Id}/played`, { method: 'GET' })).status).toBe(405);
  });

  describe('trailers', () => {
    const mp4Trailer = () => films().map((f) => s.jf.library.items.get(f.localTrailerIds[0] ?? '')).find((t) => t?.Container === 'mp4')!;
    const mkvTrailer = () => films().map((f) => s.jf.library.items.get(f.localTrailerIds[0] ?? '')).find((t) => t?.Container === 'mkv')!;

    it('streams the static file with the user token in the header only', async () => {
      const t = mp4Trailer();
      const bytes = makeTrailer(t.Id, 'mp4');
      const r = await req(`/api/trailer/${t.Id}`);
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('video/mp4');
      expect(r.headers['content-length']).toBe(String(bytes.length));
      expect(r.headers['accept-ranges']).toBe('bytes');
      expect(r.body.equals(bytes)).toBe(true);
      const sent = lastJf((p) => p.startsWith('/Videos/'));
      expect(sent.path).toBe(`/Videos/${t.Id}/stream`);
      expect(sent.query).toEqual({ static: 'true', mediaSourceId: t.Id });
      expect(sent.auth.Token).toBe(tokens[0]);
    });

    it('Range: 206 with the right bytes, suffix ranges, 416 past the end', async () => {
      const t = mp4Trailer();
      const bytes = makeTrailer(t.Id, 'mp4');
      const r = await req(`/api/trailer/${t.Id}`, { headers: { range: 'bytes=100-199' } });
      expect(r.status).toBe(206);
      expect(r.headers['content-range']).toBe(`bytes 100-199/${bytes.length}`);
      expect(r.headers['content-length']).toBe('100');
      expect(r.body.equals(bytes.subarray(100, 200))).toBe(true);
      const open = await req(`/api/trailer/${t.Id}`, { headers: { range: `bytes=${bytes.length - 10}-` } });
      expect(open.status).toBe(206);
      expect(open.body.equals(bytes.subarray(bytes.length - 10))).toBe(true);
      const suffix = await req(`/api/trailer/${t.Id}`, { headers: { range: 'bytes=-16' } });
      expect(suffix.status).toBe(206);
      expect(suffix.body.equals(bytes.subarray(bytes.length - 16))).toBe(true);
      const past = await req(`/api/trailer/${t.Id}`, { headers: { range: `bytes=${bytes.length + 5}-` } });
      expect(past.status).toBe(416);
      expect(past.headers['content-range']).toBe(`bytes */${bytes.length}`);
      // Garbage Range headers are not passed on.
      const junk = await req(`/api/trailer/${t.Id}`, { headers: { range: 'lines=1-2' } });
      expect(junk.status).toBe(200);
      expect(lastJf((p) => p.startsWith('/Videos/')).auth.Token).toBe(tokens[0]);
    });

    it('non-browser containers go through a progressive mp4 transcode', async () => {
      const t = mkvTrailer();
      const r = await req(`/api/trailer/${t.Id}`, { headers: { range: 'bytes=0-' } });
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('video/mp4');
      expect(r.body.equals(makeTrailer(t.Id, 'mp4'))).toBe(true);
      const sent = lastJf((p) => p.startsWith('/Videos/'));
      expect(sent.path).toBe(`/Videos/${t.Id}/stream.mp4`);
      expect(sent.query).toMatchObject({ videoCodec: 'h264', audioCodec: 'aac', mediaSourceId: t.Id });
      expect(sent.query.api_key).toBeUndefined();
    });

    it('only trailers: films and unknown ids are 404', async () => {
      expect((await req(`/api/trailer/${byName('The Lantern Keeper').Id}`)).status).toBe(404);
      expect((await req(`/api/trailer/${'0'.repeat(32)}`)).status).toBe(404);
      expect((await req(`/api/trailer/not..valid`)).status).toBe(404);
    });
  });

  it('guest account: unlinked users browse as the guest, read-only', async () => {
    const guestToken = s.jf.login('Guest');
    tokens.push(guestToken);
    const guest = s.jf.userByName('Guest')!;
    await s.app.store.setAccount(GUEST_KEY, { jellyfinUserId: guest.Id, jellyfinName: guest.Name, token: guestToken, serverId: s.jf.serverId, linkedAt: new Date().toISOString() });
    try {
      const home = await getJson<LibraryHome>('/api/library/home', { user: CLEO });
      expect(home.continueWatching).toEqual([]);
      const sent = lastJf((p) => p === '/UserItems/Resume');
      expect(sent.userId).toBe(guest.Id);
      expect(sent.auth.Device).toBe('Cleo');
      const t = mp4Trailer();
      expect((await req(`/api/trailer/${t.Id}`, { user: CLEO, headers: { range: 'bytes=0-9' } })).status).toBe(206);
      const r = await req(`/api/library/item/${byName('Paper Comets').Id}/played`, { user: CLEO, method: 'POST', body: '{"watched":true}' });
      expect(r.status).toBe(403);
      expect(r.json()).toEqual({ error: 'guest_read_only' });
      // A linked user still uses their own account.
      await getJson('/api/library/views');
      expect(lastJf((p) => p === '/UserViews' || p === '/Items').userId).toBe(s.jf.userByName('Ada')!.Id);
    } finally {
      await s.app.store.setAccount(GUEST_KEY, null);
    }
    expect((await req('/api/library/home', { user: CLEO })).status).toBe(403);

    function mp4Trailer() {
      return films().map((f) => s.jf.library.items.get(f.localTrailerIds[0] ?? '')).find((x) => x?.Container === 'mp4')!;
    }
  });

  it('no Jellyfin token in any response body or header', () => {
    expect(responses.length).toBeGreaterThan(50);
    expect(tokens.length).toBe(3);
    for (const r of responses) {
      const headers = JSON.stringify(r.headers);
      const body = r.body.toString('latin1');
      for (const t of tokens) {
        expect(headers).not.toContain(t);
        expect(body).not.toContain(t);
      }
      expect(body).not.toContain(s.jf.url);
      expect(headers).not.toContain(s.jf.url);
    }
  });
});
