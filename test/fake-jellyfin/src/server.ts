// Fake Jellyfin HTTP API (the subset the add-on uses) backed by the invented Demo Library, incl. Quick Connect
// (Initiate / Connect / Authorize / Authenticate, on-off toggle) and token revocation (Sessions/Logout, DELETE /Devices).
// Auth: `Authorization: MediaBrowser ..., Token="..."` (or X-Emby-Authorization / X-Emby-Token). Tokens are random
// per run. Every request's parsed auth header is recorded (`requests`) so tests can check the client's identity.
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildDemoLibrary, SERVER_ID, SERVER_NAME, TICKS_PER_SECOND, type DemoItem, type DemoLibrary, type DemoUser } from './library.js';
import { colourOf, makePng, makeTrailer, padPng } from './media.js';

export interface FakeJellyfinOptions {
  port?: number;
  host?: string;
  /** Quick Connect switched on (default true). */
  quickConnect?: boolean;
  /** Delay every response (ms), for timeout tests. */
  delayMs?: number;
  /** Scale tests: extra generated films (DemoLibraryOptions.extraFilms). */
  extraFilms?: number;
  /** Scale tests: images sized like real JPEG posters (about 0.2 byte per pixel, a 1000 × 1500 original, smaller
   *  when the request asks for fillWidth / maxWidth) instead of tiny solid PNGs. */
  realImages?: boolean;
  /** Scale tests: time to answer each image request (a small server resizing posters). */
  imageMs?: number;
  /** Scale tests: time per 100 items in an /Items answer (a small server reading many films with their fields). */
  itemsMsPer100?: number;
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  /** Parsed MediaBrowser auth fields (Client, Device, DeviceId, Version, Token). */
  auth: Record<string, string>;
  userId: string | null;
}

interface QuickConnectRequest {
  Secret: string;
  Code: string;
  DeviceId: string;
  DeviceName: string;
  AppName: string;
  AppVersion: string;
  DateAdded: string;
  Authenticated: boolean;
  userId?: string;
}

export interface FakeJellyfin {
  port: number;
  /** http://host:port */
  url: string;
  serverId: string;
  library: DemoLibrary;
  requests: RecordedRequest[];
  imageRequests: string[];
  /** Log a user in directly (tests): returns a fresh token. */
  login(userName: string): string;
  /** Authorize a pending Quick Connect code for a user (what the TV does on link_account). */
  authorizeQuickConnect(code: string, userId: string): boolean;
  userByName(name: string): DemoUser | undefined;
  /** Quick Connect toggle (off: Enabled → false, Initiate → 401). */
  quickConnectEnabled: boolean;
  /** Whether a token is still valid (not logged out / revoked). */
  tokenValid(token: string): boolean;
  /** Every token issued so far (valid or not), to check none leaks into replies or logs. */
  issuedTokens(): string[];
  /** Forget every pending Quick Connect request (its code and secret expire). */
  expireQuickConnect(): void;
  delayMs: number;
  close(): Promise<void>;
}

export function parseAuth(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  const body = header.replace(/^\s*(MediaBrowser|Emby)\s+/i, '');
  for (const m of body.matchAll(/(\w+)="([^"]*)"/g)) {
    let v = m[2]!;
    try {
      v = decodeURIComponent(v);
    } catch {
      // keep raw
    }
    out[m[1]!] = v;
  }
  return out;
}

const ticks = (s: number) => Math.round(s * TICKS_PER_SECOND);

export async function startFakeJellyfin(opts: FakeJellyfinOptions = {}): Promise<FakeJellyfin> {
  const lib = buildDemoLibrary({ extraFilms: opts.extraFilms ?? 0 });
  const allUsers = [...lib.users, lib.guest];
  const tokens = new Map<string, string>(); // token → userId
  const tokenDevice = new Map<string, string>(); // token → DeviceId it was issued to
  const issued: string[] = [];
  const qc = new Map<string, QuickConnectRequest>(); // secret → request
  const requests: RecordedRequest[] = [];
  const imageRequests: string[] = [];
  const trailers = new Map<string, Buffer>();
  const fake = { quickConnectEnabled: opts.quickConnect ?? true, delayMs: opts.delayMs ?? 0 } as FakeJellyfin;

  const issue = (userId: string, deviceId = '') => {
    const t = randomBytes(16).toString('hex');
    tokens.set(t, userId);
    tokenDevice.set(t, deviceId);
    issued.push(t);
    return t;
  };
  const revoke = (t: string) => {
    tokens.delete(t);
    tokenDevice.delete(t);
  };
  const userDto = (u: DemoUser) => ({
    Id: u.Id,
    Name: u.Name,
    ServerId: SERVER_ID,
    HasPassword: Boolean(u.password),
    HasConfiguredPassword: Boolean(u.password),
    Policy: { IsAdministrator: u.isAdmin, IsHidden: false, IsDisabled: false },
  });
  const authResult = (u: DemoUser, deviceId = '') => ({ User: userDto(u), AccessToken: issue(u.Id, deviceId), ServerId: SERVER_ID, SessionInfo: {} });

  const children = (it: DemoItem): DemoItem[] => {
    if (it.Type === 'BoxSet') return it.childIds.map((id) => lib.items.get(id)!).filter(Boolean);
    return [...lib.items.values()].filter((c) => c.ParentId === it.Id && c.Type !== 'Trailer');
  };
  const descendants = (rootId: string): DemoItem[] => {
    const out: DemoItem[] = [];
    const walk = (id: string) => {
      for (const c of lib.items.values()) {
        if (c.ParentId !== id || c.Type === 'Trailer') continue;
        out.push(c);
        walk(c.Id);
      }
    };
    walk(rootId);
    return out;
  };

  const userDataOf = (userId: string | null, it: DemoItem) => {
    const d = userId ? lib.userData.get(userId)?.get(it.Id) : undefined;
    const base = {
      PlaybackPositionTicks: d?.positionTicks ?? 0,
      PlayCount: d?.played ? 1 : 0,
      IsFavorite: d?.favorite ?? false,
      Played: d?.played ?? false,
      ...(d?.lastPlayed ? { LastPlayedDate: d.lastPlayed } : {}),
      Key: it.Id,
    };
    if (it.Type === 'Series' || it.Type === 'Season' || it.Type === 'BoxSet') {
      const leaves = it.Type === 'BoxSet' ? children(it) : descendants(it.Id).filter((x) => x.Type === 'Episode');
      const unplayed = leaves.filter((x) => !(userId && lib.userData.get(userId)?.get(x.Id)?.played)).length;
      return { ...base, UnplayedItemCount: unplayed, Played: unplayed === 0 && leaves.length > 0 };
    }
    return base;
  };

  /** Like Jellyfin: detail-only fields come with a single item (`full`) or when named in `fields`. */
  type DetailField = 'People' | 'Studios' | 'Chapters' | 'MediaStreams' | 'MediaSources';
  const dto = (it: DemoItem, userId: string | null, opts: { full?: boolean; fields?: string[] } = {}) => {
    const { localTrailerIds, childIds: _c, People, Studios, Chapters, MediaStreams, VideoRangeType: _v, Container, ...rest } = it;
    const want = (f: DetailField) => opts.full || (opts.fields ?? []).includes(f);
    const video = it.Type === 'Movie' || it.Type === 'Episode' || it.Type === 'Trailer';
    const detail = {
      ...(want('People') && People ? { People } : {}),
      ...(want('Studios') && Studios ? { Studios } : {}),
      ...(want('Chapters') && Chapters ? { Chapters } : {}),
      ...(want('MediaStreams') && MediaStreams ? { MediaStreams } : {}),
      ...(want('MediaSources') && video
        ? { MediaSources: [{ Id: it.Id, Protocol: 'File', Container: Container ?? 'mp4', RunTimeTicks: it.RunTimeTicks, MediaStreams: MediaStreams ?? [] }] }
        : {}),
    };
    return {
      ...rest,
      ...(video ? { Container: Container ?? 'mp4' } : {}),
      ...detail,
      ServerId: SERVER_ID,
      LocalTrailerCount: localTrailerIds.length,
      ...(it.Type === 'BoxSet' || it.Type === 'Series' || it.Type === 'Season' || it.Type === 'CollectionFolder' ? { ChildCount: children(it).length, IsFolder: true } : { IsFolder: false }),
      MediaType: it.Type === 'Movie' || it.Type === 'Episode' || it.Type === 'Trailer' ? 'Video' : 'Unknown',
      UserData: userDataOf(userId, it),
    };
  };

  const page = (list: DemoItem[], q: URLSearchParams, userId: string | null) => {
    const start = Math.max(0, Number(q.get('startIndex') ?? q.get('StartIndex') ?? 0) || 0);
    const limitRaw = q.get('limit') ?? q.get('Limit');
    const limit = limitRaw === null ? list.length : Math.max(0, Number(limitRaw) || 0);
    const fields = (q.get('fields') ?? q.get('Fields') ?? '').split(',').filter(Boolean);
    return { Items: list.slice(start, start + limit).map((i) => dto(i, userId, { fields })), TotalRecordCount: list.length, StartIndex: start };
  };

  const get = (q: URLSearchParams, name: string) => q.get(name) ?? q.get(name[0]!.toUpperCase() + name.slice(1));

  const queryItems = (q: URLSearchParams, userId: string | null): DemoItem[] => {
    let list: DemoItem[];
    const parentId = get(q, 'parentId');
    const recursive = get(q, 'recursive') === 'true';
    const ids = get(q, 'ids');
    if (ids) list = ids.split(',').map((id) => lib.items.get(id)!).filter(Boolean);
    else if (parentId) {
      const parent = lib.items.get(parentId);
      list = !parent ? [] : recursive ? (parent.Type === 'BoxSet' ? children(parent) : descendants(parentId)) : children(parent);
    } else list = [...lib.items.values()].filter((i) => i.Type !== 'CollectionFolder' && i.Type !== 'Trailer');
    const types = get(q, 'includeItemTypes')?.split(',').filter(Boolean);
    if (types?.length) list = list.filter((i) => types.includes(i.Type));
    const term = get(q, 'searchTerm')?.toLowerCase();
    if (term) list = list.filter((i) => i.Name.toLowerCase().includes(term));
    const starts = get(q, 'nameStartsWith')?.toLowerCase();
    if (starts) list = list.filter((i) => i.SortName.toLowerCase().startsWith(starts));
    const lessThan = get(q, 'nameLessThan')?.toLowerCase();
    if (lessThan) list = list.filter((i) => i.SortName.toLowerCase() < lessThan);
    const genres = get(q, 'genres')?.split('|').filter(Boolean);
    if (genres?.length) list = list.filter((i) => i.Genres.some((g) => genres.includes(g)));
    const tags = get(q, 'tags')?.split('|').filter(Boolean);
    if (tags?.length) list = list.filter((i) => i.Tags.some((g) => tags.includes(g)));
    const years = get(q, 'years')?.split(',').map(Number).filter(Number.isFinite);
    if (years?.length) list = list.filter((i) => i.ProductionYear !== undefined && years.includes(i.ProductionYear));
    const personIds = get(q, 'personIds')?.split(',').filter(Boolean);
    if (personIds?.length) list = list.filter((i) => (i.People ?? []).some((p) => personIds.includes(p.Id)));
    const ratings = get(q, 'officialRatings')?.split('|').filter(Boolean);
    if (ratings?.length) list = list.filter((i) => i.OfficialRating !== undefined && ratings.includes(i.OfficialRating));
    if (get(q, 'is4K') === 'true') list = list.filter((i) => (i.Width ?? 0) >= 3800);
    // Like Jellyfin's /Items there is no HDR filter here: clients filter on the video stream's VideoRange.
    const filters = get(q, 'filters')?.split(',').filter(Boolean) ?? [];
    const ud = (i: DemoItem) => userDataOf(userId, i);
    for (const f of filters) {
      if (f === 'IsPlayed') list = list.filter((i) => ud(i).Played);
      if (f === 'IsUnplayed') list = list.filter((i) => !ud(i).Played);
      if (f === 'IsFavorite') list = list.filter((i) => ud(i).IsFavorite);
      if (f === 'IsResumable') list = list.filter((i) => ud(i).PlaybackPositionTicks > 0);
    }
    const sortBy = (get(q, 'sortBy') ?? 'SortName').split(',');
    const desc = get(q, 'sortOrder') === 'Descending';
    const key = (i: DemoItem, s: string): string | number => {
      switch (s) {
        case 'DateCreated':
          return i.DateCreated;
        case 'ProductionYear':
          return i.ProductionYear ?? 0;
        case 'PremiereDate':
          return i.PremiereDate ?? '';
        case 'CommunityRating':
          return i.CommunityRating ?? 0;
        case 'CriticRating':
          return i.CriticRating ?? 0;
        case 'Runtime':
          return i.RunTimeTicks ?? 0;
        case 'DatePlayed':
          return ud(i).LastPlayedDate ?? '';
        case 'Random':
          return i.Id;
        default:
          return i.SortName.toLowerCase();
      }
    };
    list = [...list].sort((a, b) => {
      for (const s of sortBy) {
        const ka = key(a, s);
        const kb = key(b, s);
        if (ka < kb) return desc ? 1 : -1;
        if (ka > kb) return desc ? -1 : 1;
      }
      return a.SortName.localeCompare(b.SortName);
    });
    return list;
  };

  const trailerBytes = (id: string, container: 'mp4' | 'webm' | 'mkv') => {
    const key = `${id}.${container}`;
    let b = trailers.get(key);
    if (!b) trailers.set(key, (b = makeTrailer(id, container)));
    return b;
  };

  const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(body === undefined ? '' : JSON.stringify(body));
  };

  const readBody = (req: http.IncomingMessage) =>
    new Promise<Record<string, unknown>>((resolve) => {
      let s = '';
      req.on('data', (d: Buffer) => (s += d.toString()));
      req.on('end', () => {
        try {
          resolve(s ? (JSON.parse(s) as Record<string, unknown>) : {});
        } catch {
          resolve({});
        }
      });
    });

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    const q = url.searchParams;
    const method = req.method ?? 'GET';
    const authHeader = (req.headers.authorization as string | undefined) ?? (req.headers['x-emby-authorization'] as string | undefined);
    const auth = parseAuth(authHeader);
    const token = auth.Token ?? (req.headers['x-emby-token'] as string | undefined) ?? q.get('api_key') ?? undefined;
    const userId = token ? (tokens.get(token) ?? null) : null;
    requests.push({ method, path: p, query: Object.fromEntries(q), auth, userId });
    if (fake.delayMs) await new Promise((r) => setTimeout(r, fake.delayMs));
    const user = allUsers.find((u) => u.Id === userId);
    const needUser = () => {
      if (!user) sendJson(res, 401, undefined);
      return user;
    };
    let m: RegExpExecArray | null;

    // Test-only hook for other processes (the dev fake HA's link_account): authorize a Quick Connect code.
    if (p === '/__fake/quickconnect/authorize' && method === 'POST') {
      return sendJson(res, 200, fake.authorizeQuickConnect(q.get('code') ?? '', q.get('userId') ?? ''));
    }
    if (p === '/System/Info/Public') return sendJson(res, 200, { Id: SERVER_ID, ServerName: SERVER_NAME, Version: '10.10.7', ProductName: 'Jellyfin Server', StartupWizardCompleted: true });
    if (p === '/Users/AuthenticateByName' && method === 'POST') {
      const body = await readBody(req);
      const u = allUsers.find((x) => x.Name.toLowerCase() === String(body.Username ?? '').toLowerCase());
      if (!u || u.password !== String(body.Pw ?? '')) return sendJson(res, 401, undefined);
      return sendJson(res, 200, authResult(u, auth.DeviceId ?? ''));
    }
    if (p === '/QuickConnect/Enabled') return sendJson(res, 200, fake.quickConnectEnabled);
    if (p === '/QuickConnect/Initiate' && method === 'POST') {
      if (!fake.quickConnectEnabled) return sendJson(res, 401, undefined);
      const r: QuickConnectRequest = {
        Secret: randomBytes(32).toString('hex'),
        Code: String(100000 + (randomBytes(3).readUIntBE(0, 3) % 900000)),
        DeviceId: auth.DeviceId ?? '',
        DeviceName: auth.Device ?? '',
        AppName: auth.Client ?? '',
        AppVersion: auth.Version ?? '',
        DateAdded: new Date().toISOString(),
        Authenticated: false,
      };
      qc.set(r.Secret, r);
      return sendJson(res, 200, r);
    }
    if (p === '/QuickConnect/Connect') {
      const r = qc.get(q.get('secret') ?? '');
      if (!r) return sendJson(res, 404, undefined);
      const { userId: _u, ...pub } = r;
      return sendJson(res, 200, pub);
    }
    if (p === '/QuickConnect/Authorize' && method === 'POST') {
      const u = needUser();
      if (!u) return;
      const target = q.get('userId') ?? u.Id;
      if (target !== u.Id && !u.isAdmin) return sendJson(res, 403, undefined);
      return sendJson(res, 200, fake.authorizeQuickConnect(q.get('code') ?? '', target));
    }
    if (p === '/Users/AuthenticateWithQuickConnect' && method === 'POST') {
      const body = await readBody(req);
      const r = qc.get(String(body.Secret ?? ''));
      if (!r || !r.Authenticated || !r.userId) return sendJson(res, 400, undefined);
      qc.delete(r.Secret); // one use
      return sendJson(res, 200, authResult(allUsers.find((u) => u.Id === r.userId)!, r.DeviceId));
    }
    // Revoke the calling token (what a client does on sign-out).
    if (p === '/Sessions/Logout' && method === 'POST') {
      if (!needUser()) return;
      revoke(token!);
      res.writeHead(204).end();
      return;
    }
    // Admins: delete a device and every token issued to it.
    if (p === '/Devices' && method === 'DELETE') {
      const u = needUser();
      if (!u) return;
      if (!u.isAdmin) return sendJson(res, 403, undefined);
      const id = q.get('id') ?? '';
      for (const [t, d] of [...tokenDevice]) if (d === id) revoke(t);
      res.writeHead(204).end();
      return;
    }
    if (p === '/Users/Me') {
      const u = needUser();
      if (u) sendJson(res, 200, userDto(u));
      return;
    }
    if ((m = /^\/Items\/([0-9a-f]{32})\/Images\/(\w+)(?:\/\d+)?$/.exec(p))) {
      // Like Jellyfin, images don't need a token.
      const it = lib.items.get(m[1]!) ?? lib.people.find((x) => x.Id === m![1]);
      if (!it) return sendJson(res, 404, undefined);
      imageRequests.push(`${m[1]}/${m[2]}`);
      if (opts.imageMs) await new Promise((r) => setTimeout(r, opts.imageMs));
      if (opts.realImages) {
        const [ow, oh] = m[2] === 'Primary' ? [1000, 1500] : [1920, 1080];
        const want = Number(q.get('fillWidth') ?? q.get('maxWidth') ?? q.get('width') ?? 0) || ow;
        const w = Math.min(ow, Math.max(8, want));
        const h = Math.round((w * oh) / ow);
        const png = padPng(makePng(w, h, colourOf(`${it.Id}:${m[2]}`)), Math.round(w * h * 0.2));
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length }).end(png);
        return;
      }
      const w = Math.min(400, Math.max(8, Number(q.get('fillWidth') ?? q.get('maxWidth') ?? 200) || 200));
      const h = m[2] === 'Primary' ? Math.round(w * 1.5) : Math.round(w * 0.5625);
      const png = makePng(w, h, colourOf(`${it.Id}:${m[2]}`));
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length }).end(png);
      return;
    }
    if ((m = /^\/Videos\/([0-9a-f]{32})\/stream(?:\.(mp4|webm|mkv))?$/.exec(p))) {
      const it = lib.items.get(m[1]!);
      if (!it || it.Type !== 'Trailer') return sendJson(res, 404, undefined);
      if (!user && !q.get('api_key')) return sendJson(res, 401, undefined);
      // /stream (static) serves the file as it is; /stream.<ext> is a progressive transcode into that container.
      const container = m[2] === 'webm' ? 'webm' : m[2] === 'mp4' ? 'mp4' : it.Container === 'mkv' ? 'mkv' : 'mp4';
      const body = trailerBytes(it.Id, container);
      const type = container === 'webm' ? 'video/webm' : container === 'mkv' ? 'video/x-matroska' : 'video/mp4';
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
      if (range && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : body.length - Number(range[2]);
        let end = range[1] && range[2] ? Number(range[2]) : body.length - 1;
        start = Math.max(0, start);
        end = Math.min(body.length - 1, end);
        if (start > end) {
          res.writeHead(416, { 'content-range': `bytes */${body.length}` }).end();
          return;
        }
        res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': end - start + 1 });
        res.end(body.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': body.length }).end(body);
      return;
    }

    // Everything below needs a signed-in user.
    const u = needUser();
    if (!u) return;
    if (p === '/UserViews' || /^\/Users\/[0-9a-f]{32}\/Views$/.test(p)) return sendJson(res, 200, { Items: lib.views.map((v) => dto(v, u.Id)), TotalRecordCount: lib.views.length });
    if (p === '/Items') {
      const body = page(queryItems(q, u.Id), q, u.Id);
      if (opts.itemsMsPer100) await new Promise((r) => setTimeout(r, (opts.itemsMsPer100! * body.Items.length) / 100));
      return sendJson(res, 200, body);
    }
    if (p === '/Items/Latest' || /^\/Users\/[0-9a-f]{32}\/Items\/Latest$/.test(p)) {
      // Newest films and series under a library (episodes are grouped into their series, as Jellyfin does).
      const parentId = get(q, 'parentId');
      const pool = parentId ? descendants(parentId) : [...lib.items.values()];
      const list = pool.filter((i) => i.Type === 'Movie' || i.Type === 'Series').sort((a, b) => b.DateCreated.localeCompare(a.DateCreated));
      const limit = Number(get(q, 'limit') ?? 20) || 20;
      return sendJson(res, 200, list.slice(0, limit).map((i) => dto(i, u.Id)));
    }
    if (p === '/Persons') {
      const term = (get(q, 'searchTerm') ?? '').toLowerCase();
      const list = lib.people.filter((x) => !term || x.Name.toLowerCase().includes(term));
      const limit = Number(get(q, 'limit') ?? list.length) || list.length;
      return sendJson(res, 200, {
        Items: list.slice(0, limit).map((x) => ({ Id: x.Id, Name: x.Name, Type: 'Person', ServerId: SERVER_ID, ImageTags: { Primary: x.PrimaryImageTag } })),
        TotalRecordCount: list.length,
        StartIndex: 0,
      });
    }
    if ((m = /^(?:\/UserPlayedItems|\/Users\/[0-9a-f]{32}\/PlayedItems)\/([0-9a-f]{32})$/.exec(p)) && (method === 'POST' || method === 'DELETE')) {
      const it = lib.items.get(m[1]!);
      if (!it) return sendJson(res, 404, undefined);
      const played = method === 'POST';
      const mine = lib.userData.get(u.Id)!;
      const leaves = it.Type === 'BoxSet' ? children(it) : it.Type === 'Series' || it.Type === 'Season' ? descendants(it.Id).filter((x) => x.Type === 'Episode') : [it];
      for (const leaf of leaves) {
        const d = mine.get(leaf.Id) ?? { positionTicks: 0, played: false, favorite: false };
        mine.set(leaf.Id, { ...d, played, positionTicks: 0, ...(played ? { lastPlayed: new Date().toISOString() } : {}) });
      }
      return sendJson(res, 200, userDataOf(u.Id, it));
    }
    if (p === '/UserItems/Resume' || /^\/Users\/[0-9a-f]{32}\/Items\/Resume$/.test(p)) {
      const list = [...lib.items.values()]
        .filter((i) => (lib.userData.get(u.Id)?.get(i.Id)?.positionTicks ?? 0) > 0)
        .sort((a, b) => (lib.userData.get(u.Id)!.get(b.Id)!.lastPlayed ?? '').localeCompare(lib.userData.get(u.Id)!.get(a.Id)!.lastPlayed ?? ''));
      return sendJson(res, 200, page(list, q, u.Id));
    }
    if (p === '/Shows/NextUp') {
      // Per series: the first unplayed episode after the last played one (only series the user has started).
      const out: DemoItem[] = [];
      for (const s of [...lib.items.values()].filter((i) => i.Type === 'Series')) {
        if (q.get('seriesId') && q.get('seriesId') !== s.Id) continue;
        const eps = descendants(s.Id)
          .filter((i) => i.Type === 'Episode')
          .sort((a, b) => (a.ParentIndexNumber! - b.ParentIndexNumber!) * 1000 + (a.IndexNumber! - b.IndexNumber!));
        const played = (e: DemoItem) => lib.userData.get(u.Id)?.get(e.Id)?.played === true;
        const last = eps.map(played).lastIndexOf(true);
        if (last >= 0 && eps[last + 1]) out.push(eps[last + 1]!);
      }
      return sendJson(res, 200, page(out, q, u.Id));
    }
    if ((m = /^\/Shows\/([0-9a-f]{32})\/Seasons$/.exec(p))) {
      const list = children(lib.items.get(m[1]!) ?? ({} as DemoItem)).filter((i) => i.Type === 'Season');
      return sendJson(res, 200, page(list, q, u.Id));
    }
    if ((m = /^\/Shows\/([0-9a-f]{32})\/Episodes$/.exec(p))) {
      const season = q.get('seasonId');
      const list = descendants(m[1]!).filter((i) => i.Type === 'Episode' && (!season || i.SeasonId === season));
      return sendJson(res, 200, page(list, q, u.Id));
    }
    if ((m = /^(?:\/Users\/[0-9a-f]{32})?\/Items\/([0-9a-f]{32})$/.exec(p))) {
      const it = lib.items.get(m[1]!);
      return it ? sendJson(res, 200, dto(it, u.Id, { full: true })) : sendJson(res, 404, undefined);
    }
    if ((m = /^\/Items\/([0-9a-f]{32})\/Similar$/.exec(p))) {
      const it = lib.items.get(m[1]!);
      if (!it) return sendJson(res, 404, undefined);
      const list = [...lib.items.values()].filter((i) => i.Id !== it.Id && i.Type === it.Type && i.Genres.some((g) => it.Genres.includes(g)));
      return sendJson(res, 200, page(list, q, u.Id));
    }
    if ((m = /^(?:\/Users\/[0-9a-f]{32})?\/Items\/([0-9a-f]{32})\/LocalTrailers$/.exec(p))) {
      const it = lib.items.get(m[1]!);
      if (!it) return sendJson(res, 404, undefined);
      return sendJson(res, 200, it.localTrailerIds.map((id) => dto(lib.items.get(id)!, u.Id, { full: true })));
    }
    if ((m = /^\/Items\/([0-9a-f]{32})\/PlaybackInfo$/.exec(p))) {
      const it = lib.items.get(m[1]!);
      if (!it) return sendJson(res, 404, undefined);
      return sendJson(res, 200, {
        MediaSources: [
          {
            Id: it.Id,
            Protocol: 'File',
            Container: it.Container ?? 'mp4',
            Size: it.Type === 'Trailer' ? trailerBytes(it.Id, it.Container === 'mkv' ? 'mkv' : 'mp4').length : 0,
            RunTimeTicks: it.RunTimeTicks ?? ticks(3),
            SupportsDirectPlay: true,
            SupportsDirectStream: true,
            SupportsTranscoding: true,
            MediaStreams: [
              { Type: 'Video', Codec: 'h264', Index: 0, Width: it.Width ?? 1920, Height: it.Height ?? 1080 },
              { Type: 'Audio', Codec: 'aac', Index: 1, Language: 'eng', DisplayTitle: 'English - AAC - Stereo' },
            ],
          },
        ],
        PlaySessionId: randomBytes(8).toString('hex'),
      });
    }
    sendJson(res, 404, undefined);
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  const host = opts.host ?? '127.0.0.1';
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, host, resolve));
  const port = (server.address() as AddressInfo).port;

  Object.assign(fake, {
    port,
    url: `http://${host}:${port}`,
    serverId: SERVER_ID,
    library: lib,
    requests,
    imageRequests,
    login: (name: string) => {
      const u = allUsers.find((x) => x.Name.toLowerCase() === name.toLowerCase());
      if (!u) throw new Error(`no demo user ${name}`);
      return issue(u.Id);
    },
    authorizeQuickConnect: (code: string, userId: string) => {
      const r = [...qc.values()].find((x) => x.Code === code);
      if (!r || !allUsers.some((u) => u.Id === userId)) return false;
      r.Authenticated = true;
      r.userId = userId;
      return true;
    },
    userByName: (name: string) => allUsers.find((x) => x.Name.toLowerCase() === name.toLowerCase()),
    tokenValid: (t: string) => tokens.has(t),
    issuedTokens: () => [...issued],
    expireQuickConnect: () => qc.clear(),
    close: async () => {
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  });
  return fake;
}
