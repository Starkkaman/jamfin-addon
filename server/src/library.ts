// Library API logic (/api/library/*): views, items (filters / sort / paging / A–Z), letters, search, home, detail and
// the played toggle, per requesting HA user with their linked Jellyfin account (or the guest account). Maps Jellyfin
// DTOs to the small wire shapes in library-types.ts; image URLs point at the /art proxy. Home, views and letters are
// cached briefly per Jellyfin user and dropped when that user toggles played.
import type { ItemFilter, ItemsQuery, Jellyfin, JellyfinSession, JfItem, JfItemsResult, SortField } from './jellyfin.js';
import { isHdrStream, streamsSummary, type JfMediaStream } from './library-media.js';
import type {
  LibraryChapter,
  LibraryDetail,
  LibraryHome,
  LibraryImages,
  LibraryItem,
  LibraryItemsResult,
  LibraryKind,
  LibraryLetters,
  LibraryPerson,
  LibrarySearchResult,
  LibraryView,
  LocalTrailer,
  PlayedResult,
} from './library-types.js';
import { GUEST_KEY, type Store } from './store.js';

const TICKS_PER_SECOND = 10_000_000;

/** A refusal with an HTTP status and a short code for the browser. */
export class LibraryError extends Error {
  constructor(
    public status: number,
    public code: string,
    message = code,
  ) {
    super(message);
  }
}

const bad = (detail: string) => new LibraryError(400, 'bad_request', detail);

export interface LibraryUser {
  haUserId: string;
  /** HA display name: the Jellyfin device name. */
  deviceName: string;
}

/** A request's Jellyfin access: the session (token inside, server-side only) and the Jellyfin user id. */
export interface LibraryContext {
  session: JellyfinSession;
  userId: string;
  guest: boolean;
}

// --- request parsing ---------------------------------------------------------------------------------------------

export const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const TAG_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const SORTS: Record<string, { by: SortField[]; order: 'Ascending' | 'Descending' }> = {
  name: { by: ['SortName'], order: 'Ascending' },
  added: { by: ['DateCreated', 'SortName'], order: 'Descending' },
  year: { by: ['ProductionYear', 'PremiereDate', 'SortName'], order: 'Descending' },
  rating: { by: ['CommunityRating', 'SortName'], order: 'Descending' },
  runtime: { by: ['Runtime', 'SortName'], order: 'Ascending' },
};

const TYPES: Record<string, string> = {
  movie: 'Movie',
  movies: 'Movie',
  film: 'Movie',
  films: 'Movie',
  series: 'Series',
  show: 'Series',
  shows: 'Series',
  season: 'Season',
  seasons: 'Season',
  episode: 'Episode',
  episodes: 'Episode',
  boxset: 'BoxSet',
  boxsets: 'BoxSet',
  collection: 'BoxSet',
  collections: 'BoxSet',
  video: 'Video',
  videos: 'Video',
};

const FILTERS = ['unwatched', 'watched', 'favorite', 'inprogress', '4k', 'hdr'] as const;
type BrowseFilter = (typeof FILTERS)[number];

export interface BrowseQuery {
  parent: string | null;
  /** Jellyfin item types asked for (empty = the library's default). */
  types: string[];
  sort: keyof typeof SORTS;
  order: 'Ascending' | 'Descending';
  filters: Set<BrowseFilter>;
  genres: string[];
  years: number[];
  tags: string[];
  /** '#' or A–Z. */
  letter: string | null;
  start: number;
  limit: number;
}

export const DEFAULT_LIMIT = 60;
export const MAX_LIMIT = 200;

/** Repeated params and `|`-separated values (genre / tag names can contain commas). */
function multi(q: URLSearchParams, name: string): string[] {
  return q
    .getAll(name)
    .flatMap((v) => v.split('|'))
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function intParam(q: URLSearchParams, name: string, def: number, min: number, max: number): number {
  const raw = q.get(name);
  if (raw === null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw bad(`${name} must be an integer ≥ ${min}`);
  return Math.min(max, n);
}

/** Parse and validate the browse params shared by items and letters. */
export function parseBrowse(q: URLSearchParams): BrowseQuery {
  const parent = q.get('parent') || null;
  if (parent && !ID_RE.test(parent)) throw bad('parent');
  const types: string[] = [];
  for (const t of (q.get('type') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    const jf = TYPES[t];
    if (!jf) throw bad(`unknown type ${t}`);
    if (!types.includes(jf)) types.push(jf);
  }
  const sort = (q.get('sort') || 'name').toLowerCase();
  if (!SORTS[sort]) throw bad(`unknown sort ${sort}`);
  const orderRaw = (q.get('order') ?? '').toLowerCase();
  if (orderRaw && orderRaw !== 'asc' && orderRaw !== 'desc') throw bad('order must be asc or desc');
  const order = orderRaw === 'asc' ? 'Ascending' : orderRaw === 'desc' ? 'Descending' : SORTS[sort]!.order;
  const filters = new Set<BrowseFilter>();
  for (const f of (q.get('filters') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    if (!(FILTERS as readonly string[]).includes(f)) throw bad(`unknown filter ${f}`);
    filters.add(f as BrowseFilter);
  }
  if (filters.has('watched') && filters.has('unwatched')) throw bad('watched and unwatched exclude each other');
  const years: number[] = [];
  const decade = q.get('decade');
  if (decade) {
    const m = /^(\d{3})0s?$/.exec(decade.trim());
    if (!m) throw bad('decade must look like 1990 or 1990s');
    const from = Number(m[1]) * 10;
    for (let y = from; y < from + 10; y++) years.push(y);
  }
  const letterRaw = q.get('letter');
  let letter: string | null = null;
  if (letterRaw) {
    letter = letterRaw.trim().toUpperCase();
    if (!/^[A-Z#]$/.test(letter)) throw bad('letter must be # or A–Z');
  }
  return {
    parent,
    types,
    sort: sort as keyof typeof SORTS,
    order,
    filters,
    genres: multi(q, 'genre'),
    years,
    tags: multi(q, 'tag'),
    letter,
    start: intParam(q, 'start', 0, 0, 1_000_000),
    limit: intParam(q, 'limit', DEFAULT_LIMIT, 1, MAX_LIMIT),
  };
}

/** What a library lists by default. */
export function defaultTypes(kind: LibraryKind): string[] {
  if (kind === 'movies') return ['Movie'];
  if (kind === 'tvshows') return ['Series'];
  if (kind === 'boxsets') return ['BoxSet'];
  return ['Movie', 'Series', 'Video'];
}

export function kindOf(collectionType: string | undefined): LibraryKind {
  return collectionType === 'movies' || collectionType === 'tvshows' || collectionType === 'boxsets' ? collectionType : 'other';
}

/** Fields list queries ask for (the basics come anyway). */
export const LIST_FIELDS = ['ProductionYear', 'OfficialRating', 'CommunityRating', 'RunTimeTicks', 'ChildCount', 'SortName'];

/**
 * Browse query → Jellyfin /Items query. `parentKind` is the parent's library kind when the parent is a library (view);
 * then the query is recursive over the library's default types. Other parents (a collection, a series, a season)
 * list their children unless types are asked for. HDR has no Jellyfin query parameter: the caller filters on the
 * video stream (`needsHdrFilter`).
 */
export function toItemsQuery(b: BrowseQuery, parentKind: LibraryKind | null): ItemsQuery {
  const s = SORTS[b.sort]!;
  const isView = parentKind !== null;
  const types = b.types.length ? b.types : isView ? defaultTypes(parentKind) : b.parent ? [] : ['Movie', 'Series'];
  const filters: ItemFilter[] = [];
  if (b.filters.has('unwatched')) filters.push('IsUnplayed');
  if (b.filters.has('watched')) filters.push('IsPlayed');
  if (b.filters.has('favorite')) filters.push('IsFavorite');
  if (b.filters.has('inprogress')) filters.push('IsResumable');
  const q: ItemsQuery = {
    recursive: isView || !b.parent || b.types.length > 0,
    sortBy: s.by,
    sortOrder: b.order,
    fields: b.filters.has('hdr') ? [...LIST_FIELDS, 'MediaStreams'] : LIST_FIELDS,
    startIndex: b.start,
    limit: b.limit,
  };
  if (b.parent) q.parentId = b.parent;
  if (types.length) q.includeItemTypes = types;
  if (filters.length) q.filters = filters;
  if (b.genres.length) q.genres = b.genres;
  if (b.years.length) q.years = b.years;
  if (b.tags.length) q.tags = b.tags;
  if (b.filters.has('4k')) q.is4K = true;
  if (b.letter === '#') q.nameLessThan = 'A';
  else if (b.letter) q.nameStartsWith = b.letter;
  return q;
}

export function itemIsHdr(it: JfItem): boolean {
  const streams = (it.MediaStreams as JfMediaStream[] | undefined) ?? ((it.MediaSources as { MediaStreams?: JfMediaStream[] }[] | undefined)?.[0]?.MediaStreams ?? []);
  const video = streams.find((s) => s.Type === 'Video');
  return video ? isHdrStream(video) : false;
}

// --- DTO mapping -------------------------------------------------------------------------------------------------

export function artUrl(itemId: string | undefined, type: string, tag: string | undefined): string | undefined {
  if (!itemId || !tag || !ID_RE.test(itemId) || !TAG_RE.test(tag)) return undefined;
  return `art/${itemId}/${type}?tag=${tag}`;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function imagesOf(it: JfItem): { imageTags: Record<string, string>; images: LibraryImages } {
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(it.ImageTags ?? {})) if (typeof v === 'string') tags[k] = v;
  const backdrop = it.BackdropImageTags?.[0];
  if (backdrop) tags.Backdrop = backdrop;
  const images: LibraryImages = {};
  const set = (key: keyof LibraryImages, url: string | undefined) => {
    if (url && !images[key]) images[key] = url;
  };
  set('primary', artUrl(it.Id, 'Primary', tags.Primary));
  set('backdrop', artUrl(it.Id, 'Backdrop', backdrop));
  set('thumb', artUrl(it.Id, 'Thumb', tags.Thumb));
  set('logo', artUrl(it.Id, 'Logo', tags.Logo));
  // Episodes and seasons borrow their series' artwork.
  set('primary', artUrl(str(it.SeriesId), 'Primary', str(it.SeriesPrimaryImageTag)));
  set('backdrop', artUrl(str(it.ParentBackdropItemId), 'Backdrop', (it.ParentBackdropImageTags as string[] | undefined)?.[0]));
  set('thumb', artUrl(str(it.ParentThumbItemId), 'Thumb', str(it.ParentThumbImageTag)));
  set('logo', artUrl(str(it.ParentLogoItemId), 'Logo', str(it.ParentLogoImageTag)));
  return { imageTags: tags, images };
}

export function toItem(it: JfItem): LibraryItem {
  const ud = it.UserData ?? {};
  const runTicks = num(it.RunTimeTicks);
  const posTicks = num(ud.PlaybackPositionTicks) ?? 0;
  const progress = runTicks && posTicks > 0 ? Math.min(1, Math.round((posTicks / runTicks) * 1000) / 1000) : 0;
  const out: LibraryItem = {
    id: it.Id,
    name: it.Name,
    type: (it.Type ?? '').toLowerCase(),
    year: num(it.ProductionYear),
    runtime: runTicks ? Math.round(runTicks / TICKS_PER_SECOND) : null,
    rating: str(it.OfficialRating) ?? null,
    communityRating: num(it.CommunityRating),
    watched: ud.Played === true,
    progress,
    positionS: Math.round(posTicks / TICKS_PER_SECOND),
    ...imagesOf(it),
  };
  if (typeof ud.UnplayedItemCount === 'number' && (it.Type === 'Series' || it.Type === 'Season' || it.Type === 'BoxSet')) out.unwatchedCount = ud.UnplayedItemCount;
  if (it.Type === 'Episode' || it.Type === 'Season') {
    if (it.SeriesId) out.seriesId = it.SeriesId;
    if (it.SeriesName) out.seriesName = it.SeriesName;
    if (it.SeasonId) out.seasonId = it.SeasonId;
    if (typeof it.IndexNumber === 'number') out.index = it.IndexNumber;
    if (typeof it.ParentIndexNumber === 'number') out.seasonIndex = it.ParentIndexNumber;
  }
  return out;
}

interface JfPerson {
  Id?: string;
  Name?: string;
  Role?: string;
  Type?: string;
  PrimaryImageTag?: string;
  ImageTags?: Record<string, string>;
}

function toPerson(p: JfPerson): LibraryPerson {
  return {
    id: p.Id ?? '',
    name: p.Name ?? '',
    kind: p.Type ?? null,
    role: p.Role || null,
    image: artUrl(p.Id, 'Primary', p.PrimaryImageTag ?? p.ImageTags?.Primary) ?? null,
  };
}

// --- cache -------------------------------------------------------------------------------------------------------

/** Per-Jellyfin-user promise cache with a TTL; failures aren't kept. */
class UserCache {
  private users = new Map<string, Map<string, { at: number; value: Promise<unknown> }>>();

  constructor(
    private ttlMs: number,
    private now: () => number,
  ) {}

  get<T>(userId: string, key: string, load: () => Promise<T>): Promise<T> {
    let m = this.users.get(userId);
    if (!m) this.users.set(userId, (m = new Map()));
    const hit = m.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value as Promise<T>;
    const value = load();
    const entry = { at: this.now(), value };
    m.set(key, entry);
    const map = m;
    value.catch(() => {
      if (map.get(key) === entry) map.delete(key);
    });
    return value;
  }

  bust(userId: string) {
    this.users.delete(userId);
  }

  size(userId: string): number {
    return this.users.get(userId)?.size ?? 0;
  }
}

// --- the library -------------------------------------------------------------------------------------------------

export interface LibraryOptions {
  jellyfin: Jellyfin;
  store: Store;
  /** Home / views / letters cache TTL (default 30 s). */
  ttlMs?: number;
  now?: () => number;
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  return q.toString();
}

/** Run tasks with a small concurrency limit. */
async function pool<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const IMAGE_TYPES = 'Primary,Backdrop,Thumb,Logo';

export class Library {
  private cache: UserCache;

  constructor(private opts: LibraryOptions) {
    this.cache = new UserCache(opts.ttlMs ?? 30_000, opts.now ?? Date.now);
  }

  /** The Jellyfin access of a HA user: their own account, else the guest account; else 403 not_linked. */
  context(u: LibraryUser): LibraryContext {
    const own = this.opts.store.account(u.haUserId);
    const acc = own ?? this.opts.store.account(GUEST_KEY);
    if (!acc) throw new LibraryError(403, 'not_linked');
    const session = this.opts.jellyfin.session({ haUserId: u.haUserId, deviceName: u.deviceName, token: acc.token });
    return { session, userId: acc.jellyfinUserId, guest: !own };
  }

  /** Drop a Jellyfin user's cached home / views / letters. */
  invalidate(jellyfinUserId: string) {
    this.cache.bust(jellyfinUserId);
  }

  /** Cached entries for a Jellyfin user (tests). */
  cachedEntries(jellyfinUserId: string): number {
    return this.cache.size(jellyfinUserId);
  }

  views(ctx: LibraryContext): Promise<LibraryView[]> {
    return this.cache.get(ctx.userId, 'views', async () => {
      const res = await ctx.session.views(ctx.userId);
      return Promise.all(
        (res.Items ?? []).map(async (v): Promise<LibraryView> => {
          const kind = kindOf(v.CollectionType);
          const count = await ctx.session
            .items(ctx.userId, { parentId: v.Id, recursive: true, includeItemTypes: defaultTypes(kind), limit: 0, fields: [] })
            .then((r) => r.TotalRecordCount)
            .catch(() => null);
          return { id: v.Id, name: v.Name, kind, count, image: artUrl(v.Id, 'Primary', v.ImageTags?.Primary) ?? null };
        }),
      );
    });
  }

  /** The library kind of a parent id when it is one of the user's libraries, else null. */
  private async parentKind(ctx: LibraryContext, parent: string | null): Promise<LibraryKind | null> {
    if (!parent) return null;
    const view = (await this.views(ctx)).find((v) => v.id === parent);
    return view ? view.kind : null;
  }

  async items(ctx: LibraryContext, params: URLSearchParams): Promise<LibraryItemsResult> {
    const b = parseBrowse(params);
    const q = toItemsQuery(b, await this.parentKind(ctx, b.parent));
    if (!b.filters.has('hdr')) {
      const res = await ctx.session.items(ctx.userId, q);
      return { items: (res.Items ?? []).map(toItem), total: res.TotalRecordCount ?? 0, start: b.start };
    }
    // HDR: Jellyfin has no query parameter for it, so page over the filtered whole.
    const all = await ctx.session.items(ctx.userId, { ...q, startIndex: undefined, limit: undefined });
    const hdr = (all.Items ?? []).filter(itemIsHdr);
    return { items: hdr.slice(b.start, b.start + b.limit).map(toItem), total: hdr.length, start: b.start };
  }

  /** Which of # and A–Z have items for the browse query (letter, sort and paging ignored). */
  async letters(ctx: LibraryContext, params: URLSearchParams): Promise<LibraryLetters> {
    const b = { ...parseBrowse(params), letter: null, start: 0, limit: 0, sort: 'name' as const };
    const key = `letters:${JSON.stringify({ ...b, filters: [...b.filters].sort() })}`;
    return this.cache.get(ctx.userId, key, async () => {
      const base = toItemsQuery(b, await this.parentKind(ctx, b.parent));
      const counts: Record<string, number> = {};
      if (b.filters.has('hdr')) {
        const all = await ctx.session.items(ctx.userId, { ...base, startIndex: undefined, limit: undefined });
        for (const it of (all.Items ?? []).filter(itemIsHdr)) {
          const first = String(it.SortName ?? it.Name ?? '').charAt(0).toUpperCase();
          const l = /^[A-Z]$/.test(first) ? first : first < 'A' ? '#' : null;
          if (l) counts[l] = (counts[l] ?? 0) + 1;
        }
      } else {
        const totals = await pool(LETTERS, 6, (l) =>
          ctx.session
            .items(ctx.userId, { ...base, ...(l === '#' ? { nameLessThan: 'A' } : { nameStartsWith: l }), fields: [], startIndex: undefined, limit: 0, sortBy: undefined, sortOrder: undefined })
            .then((r) => r.TotalRecordCount ?? 0),
        );
        LETTERS.forEach((l, i) => {
          if (totals[i]) counts[l] = totals[i]!;
        });
      }
      return { letters: LETTERS.filter((l) => counts[l]), counts };
    });
  }

  async search(ctx: LibraryContext, params: URLSearchParams): Promise<LibrarySearchResult> {
    const q = (params.get('q') ?? '').trim().slice(0, 100);
    const want = new Set((params.get('types') || 'films,shows,episodes,people').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean));
    for (const t of want) if (!['films', 'shows', 'episodes', 'people'].includes(t)) throw bad(`unknown search type ${t}`);
    const limit = intParam(params, 'limit', 12, 1, 50);
    const empty: LibrarySearchResult = { q, films: [], shows: [], episodes: [], people: [] };
    if (!q) return empty;
    const find = async (group: string, type: string): Promise<LibraryItem[]> => {
      if (!want.has(group)) return [];
      const res = await ctx.session.items(ctx.userId, { searchTerm: q, recursive: true, includeItemTypes: [type], limit, fields: LIST_FIELDS });
      return (res.Items ?? []).map(toItem);
    };
    const people = async (): Promise<LibraryPerson[]> => {
      if (!want.has('people')) return [];
      const res = await ctx.session.json<JfItemsResult>(`/Persons?${qs({ userId: ctx.userId, searchTerm: q, limit, enableImageTypes: 'Primary' })}`);
      return (res.Items ?? []).map((p) => ({ ...toPerson({ Id: p.Id, Name: p.Name, Type: 'Person', ImageTags: p.ImageTags }), kind: null }));
    };
    const [films, shows, episodes, ppl] = await Promise.all([find('films', 'Movie'), find('shows', 'Series'), find('episodes', 'Episode'), people()]);
    return { q, films, shows, episodes, people: ppl };
  }

  home(ctx: LibraryContext): Promise<LibraryHome> {
    return this.cache.get(ctx.userId, 'home', async () => {
      const latestOf = async (v: LibraryView) => {
        const list = await ctx.session
          .json<JfItem[]>(`/Items/Latest?${qs({ userId: ctx.userId, parentId: v.id, limit: 16, fields: LIST_FIELDS.join(','), enableUserData: true, enableImageTypes: IMAGE_TYPES })}`)
          .catch(() => [] as JfItem[]);
        return { library: { id: v.id, name: v.name, kind: v.kind }, items: (Array.isArray(list) ? list : []).map(toItem) };
      };
      const [resume, nextUp, views, collections] = await Promise.all([
        ctx.session.resume(ctx.userId, { limit: 12 }),
        ctx.session.nextUp(ctx.userId, { limit: 12 }),
        this.views(ctx),
        ctx.session.items(ctx.userId, { includeItemTypes: ['BoxSet'], recursive: true, sortBy: ['SortName'], sortOrder: 'Ascending', limit: 24, fields: LIST_FIELDS }),
      ]);
      const recent = await Promise.all(views.filter((v) => v.kind !== 'boxsets').map(latestOf));
      return {
        continueWatching: (resume.Items ?? []).map(toItem),
        nextUp: (nextUp.Items ?? []).map(toItem),
        recentlyAdded: recent.filter((r) => r.items.length > 0),
        collections: (collections.Items ?? []).map(toItem),
      };
    });
  }

  async detail(ctx: LibraryContext, id: string): Promise<LibraryDetail> {
    if (!ID_RE.test(id)) throw new LibraryError(404, 'not_found');
    const s = ctx.session;
    const it = await s.item(ctx.userId, id);
    const soft = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    const type = it.Type;
    const [local, similar, seasons, nextUp, episodes, children] = await Promise.all([
      (it.LocalTrailerCount ?? 0) > 0 ? soft(s.localTrailers(ctx.userId, id), [] as JfItem[]) : Promise.resolve([] as JfItem[]),
      type === 'Movie' || type === 'Series' ? soft(s.similar(ctx.userId, id, 12), null) : Promise.resolve(null),
      type === 'Series' ? s.seasons(ctx.userId, id) : Promise.resolve(null),
      type === 'Series' ? soft(s.nextUp(ctx.userId, { seriesId: id, limit: 1 }), null) : Promise.resolve(null),
      type === 'Season' && (it.SeriesId ?? it.ParentId) ? s.episodes(ctx.userId, (it.SeriesId ?? it.ParentId)!, id) : Promise.resolve(null),
      type === 'BoxSet'
        ? s.items(ctx.userId, { parentId: id, sortBy: ['ProductionYear', 'SortName'], sortOrder: 'Ascending', fields: LIST_FIELDS })
        : Promise.resolve(null),
    ]);
    const source = (it.MediaSources as { Container?: string; MediaStreams?: JfMediaStream[] }[] | undefined)?.[0];
    const streams = source?.MediaStreams ?? (it.MediaStreams as JfMediaStream[] | undefined) ?? [];
    const media = streams.length ? { container: source?.Container ?? str(it.Container) ?? null, ...streamsSummary(streams) } : null;
    const chapters: LibraryChapter[] = ((it.Chapters as { Name?: string; StartPositionTicks?: number }[] | undefined) ?? []).map((c, i) => ({
      name: c.Name || `Chapter ${i + 1}`,
      start: Math.round((c.StartPositionTicks ?? 0) / TICKS_PER_SECOND),
    }));
    const localTrailers: LocalTrailer[] = local
      .filter((t) => ID_RE.test(t.Id))
      .map((t) => ({ id: t.Id, name: t.Name, durationS: t.RunTimeTicks ? Math.round(t.RunTimeTicks / TICKS_PER_SECOND) : null }));
    const remote = (it.RemoteTrailers ?? [])
      .filter((t) => typeof t.Url === 'string' && /^https?:\/\//i.test(t.Url))
      .map((t) => ({ name: t.Name || 'Trailer', url: t.Url }));
    const detail: LibraryDetail = {
      ...toItem(it),
      overview: str(it.Overview) ?? '',
      genres: it.Genres ?? [],
      studios: ((it.Studios as { Name?: string }[] | undefined) ?? []).map((x) => x.Name ?? '').filter(Boolean),
      tags: it.Tags ?? [],
      criticRating: num(it.CriticRating),
      premiereDate: str(it.PremiereDate) ?? null,
      favorite: it.UserData?.IsFavorite === true,
      people: ((it.People as JfPerson[] | undefined) ?? []).slice(0, 10).map(toPerson),
      media,
      chapters,
      trailers: { local: localTrailers, remote },
    };
    if (seasons) detail.seasons = (seasons.Items ?? []).map(toItem);
    if (type === 'Series') {
      const next = nextUp?.Items?.[0] ?? (await soft(this.firstUnwatched(ctx, id), null));
      detail.nextUp = next ? toItem(next) : null;
    }
    if (episodes) detail.episodes = (episodes.Items ?? []).map((e) => ({ ...toItem(e), overview: str(e.Overview) ?? '' }));
    if (children) detail.children = (children.Items ?? []).map(toItem);
    if (similar) detail.similar = (similar.Items ?? []).map(toItem);
    return detail;
  }

  /** A series nobody started (Jellyfin's next up is empty): its first episode the account hasn't watched (specials
   *  last), so the page can offer "Play S1 · E1". */
  private async firstUnwatched(ctx: LibraryContext, seriesId: string): Promise<JfItem | null> {
    const eps = (await ctx.session.episodes(ctx.userId, seriesId)).Items ?? [];
    const order = (e: JfItem) => ((e.ParentIndexNumber ?? 0) === 0 ? 1e6 : (e.ParentIndexNumber ?? 0) * 1000) + (e.IndexNumber ?? 0);
    return [...eps].filter((e) => e.Type === 'Episode' && e.UserData?.Played !== true).sort((a, b) => order(a) - order(b))[0] ?? null;
  }

  async setPlayed(ctx: LibraryContext, id: string, watched: boolean): Promise<PlayedResult> {
    if (ctx.guest) throw new LibraryError(403, 'guest_read_only');
    if (!ID_RE.test(id)) throw new LibraryError(404, 'not_found');
    try {
      await ctx.session.json(`/UserPlayedItems/${encodeURIComponent(id)}?${qs({ userId: ctx.userId })}`, { method: watched ? 'POST' : 'DELETE' });
    } finally {
      // Even a failed call may have changed something: never serve a stale home after a toggle.
      this.invalidate(ctx.userId);
    }
    return { id, watched };
  }
}
