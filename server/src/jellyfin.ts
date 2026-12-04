// Jellyfin REST client. One session per HA user: the per-user auth header carries the HA user's display name as the
// device and a stable DeviceId derived from the HA user id, so each HA user shows up as their own Jellyfin device.
// Tokens are only ever put into request headers here; error messages never include them.
import { createHash } from 'node:crypto';
import { VERSION } from './version.js';

export const CLIENT_NAME = 'Jamfin for Home Assistant';

export type JellyfinErrorKind = 'timeout' | 'network' | 'unauthorized' | 'forbidden' | 'not_found' | 'bad_request' | 'http' | 'no_server';

export class JellyfinError extends Error {
  constructor(
    public kind: JellyfinErrorKind,
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

export interface JfUserData {
  PlaybackPositionTicks?: number;
  PlayCount?: number;
  IsFavorite?: boolean;
  Played?: boolean;
  UnplayedItemCount?: number;
  LastPlayedDate?: string;
}

/** The fields the add-on reads; Jellyfin sends many more. */
export interface JfItem {
  Id: string;
  Name: string;
  Type: string;
  ServerId?: string;
  SortName?: string;
  CollectionType?: string;
  ProductionYear?: number;
  OfficialRating?: string;
  CommunityRating?: number;
  CriticRating?: number;
  RunTimeTicks?: number;
  Genres?: string[];
  Tags?: string[];
  Overview?: string;
  ParentId?: string;
  SeriesId?: string;
  SeriesName?: string;
  SeasonId?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  ImageTags?: Record<string, string>;
  BackdropImageTags?: string[];
  RemoteTrailers?: { Url: string; Name?: string }[];
  LocalTrailerCount?: number;
  ChildCount?: number;
  UserData?: JfUserData;
  [key: string]: unknown;
}

export interface JfItemsResult {
  Items: JfItem[];
  TotalRecordCount: number;
  StartIndex?: number;
}

export interface JfUser {
  Id: string;
  Name: string;
  ServerId?: string;
  HasPassword?: boolean;
  Policy?: { IsAdministrator?: boolean; IsHidden?: boolean; IsDisabled?: boolean };
  PrimaryImageTag?: string;
}

export interface JfAuthResult {
  User: JfUser;
  AccessToken: string;
  ServerId: string;
}

export interface JfQuickConnect {
  Secret: string;
  Code: string;
  Authenticated: boolean;
  DeviceId?: string;
  DeviceName?: string;
  DateAdded?: string;
}

export interface JfPublicInfo {
  Id: string;
  ServerName: string;
  Version: string;
  LocalAddress?: string;
}

export interface JfPlaybackInfo {
  MediaSources: { Id: string; Container?: string; SupportsDirectStream?: boolean; SupportsTranscoding?: boolean; [k: string]: unknown }[];
  PlaySessionId?: string;
}

export type SortField = 'SortName' | 'DateCreated' | 'ProductionYear' | 'CommunityRating' | 'CriticRating' | 'Runtime' | 'PremiereDate' | 'DatePlayed' | 'Random';
export type ItemFilter = 'IsPlayed' | 'IsUnplayed' | 'IsFavorite' | 'IsResumable';

export interface ItemsQuery {
  parentId?: string;
  includeItemTypes?: string[];
  recursive?: boolean;
  sortBy?: SortField[];
  sortOrder?: 'Ascending' | 'Descending';
  filters?: ItemFilter[];
  genres?: string[];
  years?: number[];
  tags?: string[];
  officialRatings?: string[];
  is4K?: boolean;
  isHd?: boolean;
  videoTypes?: string[];
  hasHdr?: boolean;
  nameStartsWith?: string;
  nameLessThan?: string;
  searchTerm?: string;
  ids?: string[];
  startIndex?: number;
  limit?: number;
  fields?: string[];
}

export interface JellyfinOptions {
  baseUrl: string;
  /** Per-request timeout (default 10 s). */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface SessionIdentity {
  /** HA user id: DeviceId = "jfha-" + a hash of it. */
  haUserId: string;
  /** HA user display name: the Jellyfin device name. */
  deviceName: string;
  token?: string;
}

export const DEFAULT_FIELDS = [
  'Overview',
  'Genres',
  'Tags',
  'ProductionYear',
  'OfficialRating',
  'CommunityRating',
  'CriticRating',
  'RunTimeTicks',
  'DateCreated',
  'RemoteTrailers',
  'LocalTrailerCount',
  'ChildCount',
  'MediaStreams',
];

/** Stable, non-reversible device id for a HA user. */
export function deviceIdFor(haUserId: string): string {
  return 'jfha-' + createHash('sha256').update(`jamfin-addon:${haUserId}`).digest('hex').slice(0, 24);
}

/** Header values must be latin-1 without quotes: percent-encode anything else (Jellyfin URL-decodes them). */
function headerValue(s: string): string {
  return s.replace(/["\\,%]|[^\x20-\x7e]/gu, (c) => encodeURIComponent(c));
}

export function authHeader(id: SessionIdentity, version = VERSION): string {
  const parts = [
    `Client="${headerValue(CLIENT_NAME)}"`,
    `Device="${headerValue(id.deviceName || 'Home Assistant user')}"`,
    `DeviceId="${deviceIdFor(id.haUserId)}"`,
    `Version="${headerValue(version)}"`,
  ];
  if (id.token) parts.push(`Token="${headerValue(id.token)}"`);
  return `MediaBrowser ${parts.join(', ')}`;
}

function kindFor(status: number): JellyfinErrorKind {
  if (status === 400) return 'bad_request';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  return 'http';
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

const list = (v: (string | number)[] | undefined, sep = ',') => (v && v.length ? v.join(sep) : undefined);

/** A Jellyfin session for one HA user (with or without a token). */
export class JellyfinSession {
  readonly base: string;

  constructor(
    private opts: JellyfinOptions,
    readonly identity: SessionIdentity,
  ) {
    if (!opts.baseUrl) throw new JellyfinError('no_server', 'no Jellyfin server configured');
    this.base = opts.baseUrl.replace(/\/+$/, '');
  }

  /** Raw request; the caller handles the body. Throws JellyfinError on timeouts, network errors and HTTP errors. */
  async raw(pathAndQuery: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<Response> {
    const ctrl = new AbortController();
    const timeoutMs = init.timeoutMs ?? this.opts.timeoutMs ?? 10_000;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const headers: Record<string, string> = { Authorization: authHeader(this.identity), Accept: 'application/json', ...init.headers };
    let body: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(init.body);
    }
    const method = init.method ?? 'GET';
    const what = `${method} ${pathAndQuery.split('?')[0]}`;
    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(this.base + pathAndQuery, { method, headers, body, signal: ctrl.signal });
    } catch (err) {
      clearTimeout(timer);
      if (ctrl.signal.aborted) throw new JellyfinError('timeout', `${what} timed out after ${timeoutMs} ms`);
      throw new JellyfinError('network', `${what} failed: ${(err as Error).message}`);
    }
    clearTimeout(timer);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new JellyfinError(kindFor(res.status), `${what} → HTTP ${res.status}`, res.status);
    }
    return res;
  }

  async json<T>(pathAndQuery: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await this.raw(pathAndQuery, init);
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new JellyfinError('http', `${init.method ?? 'GET'} ${pathAndQuery.split('?')[0]}: invalid JSON`, res.status);
    }
  }

  // --- server + users ---

  publicInfo() {
    return this.json<JfPublicInfo>('/System/Info/Public');
  }

  me() {
    return this.json<JfUser>('/Users/Me');
  }

  authenticateByName(username: string, password: string) {
    return this.json<JfAuthResult>('/Users/AuthenticateByName', { method: 'POST', body: { Username: username, Pw: password } });
  }

  // --- Quick Connect ---

  async quickConnectEnabled(): Promise<boolean> {
    return (await this.json<boolean>('/QuickConnect/Enabled')) === true;
  }

  quickConnectInitiate() {
    return this.json<JfQuickConnect>('/QuickConnect/Initiate', { method: 'POST' });
  }

  quickConnectState(secret: string) {
    return this.json<JfQuickConnect>(`/QuickConnect/Connect${query({ secret })}`);
  }

  /** Authorize a code as this session's (logged-in) user. */
  async quickConnectAuthorize(code: string, userId?: string): Promise<boolean> {
    return (await this.json<boolean>(`/QuickConnect/Authorize${query({ code, userId })}`, { method: 'POST' })) === true;
  }

  quickConnectAuthenticate(secret: string) {
    return this.json<JfAuthResult>('/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: secret } });
  }

  // --- library ---

  views(userId: string) {
    return this.json<JfItemsResult>(`/UserViews${query({ userId })}`);
  }

  items(userId: string, q: ItemsQuery = {}) {
    return this.json<JfItemsResult>(
      `/Items${query({
        userId,
        parentId: q.parentId,
        includeItemTypes: list(q.includeItemTypes),
        recursive: q.recursive,
        sortBy: list(q.sortBy),
        sortOrder: q.sortOrder,
        filters: list(q.filters),
        genres: list(q.genres, '|'),
        years: list(q.years),
        tags: list(q.tags, '|'),
        officialRatings: list(q.officialRatings, '|'),
        is4K: q.is4K,
        isHd: q.isHd,
        hasHdr: q.hasHdr,
        videoTypes: list(q.videoTypes),
        nameStartsWith: q.nameStartsWith,
        nameLessThan: q.nameLessThan,
        searchTerm: q.searchTerm,
        ids: list(q.ids),
        startIndex: q.startIndex,
        limit: q.limit,
        fields: list(q.fields ?? DEFAULT_FIELDS),
        enableUserData: true,
        enableImageTypes: 'Primary,Backdrop,Thumb,Logo',
      })}`,
    );
  }

  search(userId: string, term: string, opts: { includeItemTypes?: string[]; limit?: number } = {}) {
    return this.items(userId, {
      searchTerm: term,
      recursive: true,
      includeItemTypes: opts.includeItemTypes ?? ['Movie', 'Series', 'Episode', 'BoxSet'],
      limit: opts.limit ?? 50,
    });
  }

  resume(userId: string, opts: { limit?: number; mediaTypes?: string[] } = {}) {
    return this.json<JfItemsResult>(
      `/UserItems/Resume${query({ userId, limit: opts.limit ?? 24, mediaTypes: list(opts.mediaTypes ?? ['Video']), fields: list(DEFAULT_FIELDS), enableUserData: true })}`,
    );
  }

  nextUp(userId: string, opts: { limit?: number; seriesId?: string } = {}) {
    return this.json<JfItemsResult>(
      `/Shows/NextUp${query({ userId, limit: opts.limit ?? 24, seriesId: opts.seriesId, fields: list(DEFAULT_FIELDS), enableUserData: true })}`,
    );
  }

  item(userId: string, itemId: string) {
    return this.json<JfItem>(`/Items/${encodeURIComponent(itemId)}${query({ userId })}`);
  }

  similar(userId: string, itemId: string, limit = 12) {
    return this.json<JfItemsResult>(`/Items/${encodeURIComponent(itemId)}/Similar${query({ userId, limit, fields: list(DEFAULT_FIELDS) })}`);
  }

  seasons(userId: string, seriesId: string) {
    return this.json<JfItemsResult>(`/Shows/${encodeURIComponent(seriesId)}/Seasons${query({ userId, enableUserData: true })}`);
  }

  episodes(userId: string, seriesId: string, seasonId?: string) {
    return this.json<JfItemsResult>(
      `/Shows/${encodeURIComponent(seriesId)}/Episodes${query({ userId, seasonId, fields: list(DEFAULT_FIELDS), enableUserData: true })}`,
    );
  }

  localTrailers(userId: string, itemId: string) {
    return this.json<JfItem[]>(`/Items/${encodeURIComponent(itemId)}/LocalTrailers${query({ userId })}`);
  }

  /** Remote (e.g. YouTube) trailers: from the item itself. */
  async remoteTrailers(userId: string, itemId: string): Promise<{ url: string; name: string }[]> {
    const item = await this.item(userId, itemId);
    return (item.RemoteTrailers ?? []).filter((t) => typeof t.Url === 'string').map((t) => ({ url: t.Url, name: t.Name ?? '' }));
  }

  playbackInfo(userId: string, itemId: string) {
    return this.json<JfPlaybackInfo>(`/Items/${encodeURIComponent(itemId)}/PlaybackInfo${query({ userId })}`, { method: 'POST', body: {} });
  }

  /** An item image (the caller streams the body). */
  image(itemId: string, type: string, opts: { width?: number; tag?: string; quality?: number } = {}) {
    return this.raw(
      `/Items/${encodeURIComponent(itemId)}/Images/${encodeURIComponent(type)}${query({ fillWidth: opts.width, tag: opts.tag, quality: opts.quality ?? 90 })}`,
      { headers: { Accept: 'image/*' } },
    );
  }
}

/** Factory: a session per HA user against the current server URL. */
export class Jellyfin {
  constructor(private opts: Omit<JellyfinOptions, 'baseUrl'> & { baseUrl: () => string | null }) {}

  get baseUrl(): string | null {
    return this.opts.baseUrl();
  }

  session(identity: SessionIdentity): JellyfinSession {
    const baseUrl = this.opts.baseUrl();
    if (!baseUrl) throw new JellyfinError('no_server', 'no Jellyfin server known (Jamfin protocol 1.4 or the jellyfin_url option)');
    return new JellyfinSession({ ...this.opts, baseUrl }, identity);
  }
}
