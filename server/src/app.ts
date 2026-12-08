// HTTP server: the built web app, /api/ws (hub), /art (artwork proxy), /api/me, /api/health, the library API
// (/api/library/*, /api/trailer/*). Wires HA (registry → Jamfin TVs, states → hub) and the Jellyfin client.
import { EventEmitter } from 'node:events';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { Accounts, type AccountTimings } from './accounts.js';
import { Artwork, bucketWidth, parseArtRequest, type ArtworkOptions } from './artwork.js';
import { HaClient, type HaEvent, type HaState } from './ha.js';
import { Hub } from './hub.js';
import { GuestNight } from './guest/night-bridge.js';
import { startGuestServer, type GuestService } from './guest/server.js';
import { requestAllowed, routePath, upgradeRoute } from './ingress.js';
import { discoverTvs, entityIdsOf, serverUrlOf, type JamfinTv } from './jamfin.js';
import { Jellyfin, JellyfinError } from './jellyfin.js';
import { Library } from './library.js';
import { handleLibrary, isLibraryRoute, TrailerProxy } from './library-http.js';
import { log } from './log.js';
import { Store } from './store.js';
import { displayNameOf, HaUsers, identify, type HaUser, type IdentifyOptions } from './user.js';
import { VERSION } from './version.js';

export interface AppOptions {
  port: number;
  host?: string;
  haUrl: string;
  haToken: string;
  webDir: string;
  dataDir?: string;
  /** Allow any client and take the user from `?as=` (JAMFIN_DEV=1 only). */
  dev?: boolean;
  /** Trusted proxy address (default: the Supervisor ingress proxy). */
  proxyAddress?: string;
  /** Dev mode default HA user id. */
  devUser?: string;
  /** Add-on option jellyfin_url: used when the integration doesn't report its server (before protocol 1.4). */
  jellyfinUrl?: string;
  jellyfinTimeoutMs?: number;
  artwork?: Partial<Omit<ArtworkOptions, 'fetchImage'>>;
  /** Registry reload debounce (default 1000 ms). */
  registryDebounceMs?: number;
  /** Add-on option guest_user: the Jellyfin user unlinked HA users browse as (empty = no guest view). */
  guestUser?: string;
  /** Link flow timings (tests shorten them). */
  accountTimings?: Partial<AccountTimings>;
  /** HA command timeout (default 15 s; tests shorten it). */
  haCommandTimeoutMs?: number;
  /** Timeout for play / movie night starts (default PLAY_TIMEOUT_MS). */
  playTimeoutMs?: number;
  /** Movie night guest listener (its own port, outside ingress; see guest/server.ts). Absent = no guest listener. */
  guest?: { port: number; baseUrl: string; trustedProxy?: string };
}

/** jamfin-ha may power the TV on (≤ ~20 s), launch Jamfin and wait ≤ 15 s for it, then retry once: a play or a
 *  movie night start can take far longer than an ordinary command. */
export const PLAY_TIMEOUT_MS = 60_000;
const SLOW_SERVICES = new Set(['jamfin.play_item', 'jamfin.start_movie_night']);

/** The command timeout for a service call: long for play / movie night starts, else the HA client's default. */
export function serviceTimeoutMs(domain: string, service: string, playTimeoutMs = PLAY_TIMEOUT_MS): number | undefined {
  return SLOW_SERVICES.has(`${domain}.${service}`) ? playTimeoutMs : undefined;
}

export interface App {
  port: number;
  ha: HaClient;
  store: Store;
  hub: Hub;
  users: HaUsers;
  jellyfin: Jellyfin;
  artwork: Artwork;
  accounts: Accounts;
  library: Library;
  /** `jamfin_event` events (and link_account results) from HA, for the account and TV modules. */
  jamfinEvents: EventEmitter;
  /** Movie night guest links (null without a guest listener). The hub wires it: setBridgeProvider + createGuestLink. */
  guests: GuestService | null;
  tvs(): JamfinTv[];
  close(): Promise<void>;
}

/** HA event the add-on listens to: Jamfin's moments (incl. link_account results in protocol 1.4). */
export const JAMFIN_EVENT = 'jamfin_event';
const REGISTRY_EVENTS = ['device_registry_updated', 'entity_registry_updated'];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function serveStatic(webDir: string, rel: string, res: http.ServerResponse) {
  if (rel.endsWith('/')) rel += 'index.html';
  const root = path.resolve(webDir);
  let file = path.resolve(root, '.' + decodeURIComponent(rel));
  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file');
  } catch {
    // SPA fallback for paths without an extension.
    if (path.extname(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    file = path.join(root, 'index.html');
    try {
      await stat(file);
    } catch {
      res.writeHead(503, { 'content-type': 'text/plain' }).end('web app not built (run npm run build)');
      return;
    }
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
    'cache-control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

export async function startApp(opts: AppOptions): Promise<App> {
  const ingress: IdentifyOptions = {
    dev: opts.dev ?? false,
    ...(opts.proxyAddress ? { proxyAddress: opts.proxyAddress } : {}),
    ...(opts.devUser ? { devUser: opts.devUser } : {}),
  };
  const dataDir = opts.dataDir ?? process.env.JAMFIN_DATA ?? '/data';
  const store = new Store(dataDir);
  await store.load();

  const ha = new HaClient({ url: opts.haUrl, token: opts.haToken, ...(opts.haCommandTimeoutMs ? { commandTimeoutMs: opts.haCommandTimeoutMs } : {}) });
  const users = new HaUsers({ list: () => ha.listUsers() });
  const jamfinEvents = new EventEmitter();
  let states = new Map<string, HaState>();
  let tvs: JamfinTv[] = [];
  let tvEntities = new Set<string>();

  // The TV's current server, else the last one a TV reported (remembered in /data, so the library works with the TV
  // off or Jamfin closed), else the jellyfin_url option.
  const serverUrl = (): string | null => {
    for (const tv of tvs) {
      const url = serverUrlOf(tv, states);
      if (url) {
        if (url !== store.settings.lastServerUrl) void store.updateSettings({ lastServerUrl: url });
        return url;
      }
    }
    return store.settings.lastServerUrl || opts.jellyfinUrl || null;
  };
  const jellyfin = new Jellyfin({
    baseUrl: serverUrl,
    ...(opts.jellyfinTimeoutMs ? { timeoutMs: opts.jellyfinTimeoutMs } : {}),
  });

  const artwork = new Artwork({
    cacheDir: path.join(dataDir, 'cache'),
    ...opts.artwork,
    fetchImage: async (r, cred) => {
      const res = await jellyfin.session(cred).image(r.itemId, r.type, { width: r.width, ...(r.tag ? { tag: r.tag } : {}) });
      return { body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? '' };
    },
  });

  const accounts: Accounts = new Accounts({
    store,
    jellyfin,
    users,
    listUsers: () => ha.listUsers(),
    tvFor: (userId: string): JamfinTv | undefined => hub.tvFor(userId),
    states: () => states,
    callServiceWithResponse: async (d, s, data) => (await ha.callService(d, s, data, undefined, true)).response,
    events: jamfinEvents,
    guestUser: opts.guestUser,
    ...(opts.accountTimings ? { timings: opts.accountTimings } : {}),
  });
  await accounts.init();

  const library = new Library({ jellyfin, store });
  const trailers = new TrailerProxy();

  const hub: Hub = new Hub({
    tvs: () => tvs,
    states: () => states,
    store,
    users,
    callService: (d, s, data, target) => ha.callService(d, s, data, target, false, serviceTimeoutMs(d, s, opts.playTimeoutMs)),
    accounts,
    nightAccess: (haUserId, deviceName) => library.context({ haUserId, deviceName }),
    fireEvent: (eventType, data) => ha.send('fire_event', { event_type: eventType, event_data: data }),
    jellyfinUrl: serverUrl,
  });
  accounts.onChange = (userId: string) => void hub.refreshUser(userId).catch(() => undefined);

  let registryTimer: NodeJS.Timeout | null = null;
  const loadRegistry = async () => {
    const [devices, entities] = await Promise.all([ha.listDevices(), ha.listEntities()]);
    tvs = discoverTvs(entities, devices);
    tvEntities = new Set(tvs.flatMap(entityIdsOf));
    log.info(`Jamfin TVs: ${tvs.length ? tvs.map((t) => t.name).join(', ') : 'none found'}`);
    hub.tvsChanged();
  };
  const reloadRegistrySoon = () => {
    if (registryTimer) return;
    registryTimer = setTimeout(() => {
      registryTimer = null;
      void loadRegistry().catch((err: Error) => log.error(`registry reload failed: ${err.message}`));
    }, opts.registryDebounceMs ?? 1000);
  };

  ha.on('connected', () => {
    log.info(`connected to Home Assistant ${ha.haVersion}`);
    users.invalidate();
    void loadRegistry().catch((err: Error) => log.error(`registry load failed: ${err.message}`));
  });
  ha.on('disconnected', () => log.warn('disconnected from Home Assistant'));
  ha.on('auth_invalid', (err: Error) => log.error(`Home Assistant rejected the token: ${err.message}`));
  ha.on('error', (err: Error) => log.debug(`HA socket error: ${err.message}`));

  await ha.subscribeEntities((all, changed) => {
    states = all;
    if (changed.some((id) => tvEntities.has(id))) {
      hub.update();
      // Remember the server the TV reports, for when the TV is off.
      for (const tv of tvs) {
        const url = serverUrlOf(tv, states);
        if (url && url !== store.settings.lastServerUrl) void store.updateSettings({ lastServerUrl: url });
      }
    }
  });
  for (const ev of REGISTRY_EVENTS) await ha.subscribeEvents(ev, reloadRegistrySoon);
  const onJamfin = (e: HaEvent) => {
    const name = String(e.data.event ?? '');
    log.debug(`jamfin event ${name}`);
    jamfinEvents.emit('event', e);
    // v1.4: the link result is a jamfin_event {device_id, jamfin_id, event: link_account, data: {result, profile, requester}}
    // (jamfin-ha nests the moment's fields under `data`; accept a flat shape too).
    if (name === 'link_account') {
      const inner = e.data.data && typeof e.data.data === 'object' ? (e.data.data as Record<string, unknown>) : e.data;
      jamfinEvents.emit('link_account', { ...inner, device_id: e.data.device_id ?? null });
    }
  };
  await ha.subscribeEvents(JAMFIN_EVENT, onJamfin);

  /** Identity + display name of a request (null = refuse). */
  const who = async (req: http.IncomingMessage): Promise<{ user: HaUser; displayName: string } | null> => {
    const user = identify(req, ingress);
    if (!user) return null;
    const entry = await users.lookup(user.id).catch(() => undefined);
    return { user, displayName: displayNameOf(user, entry) };
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const route = routePath(req);
    if (route === '/api/health') return json(res, 200, { ok: true, version: VERSION, ha: ha.connected, tvs: tvs.length });
    if (route.startsWith('/api/') || route.startsWith('/art/')) {
      const me = await who(req);
      if (!me) return json(res, 401, { error: 'unauthorized' });
      if (route === '/api/me') {
        const isAdmin = await users.isAdmin(me.user.id).catch(() => false);
        return json(res, 200, { user: { id: me.user.id, name: me.displayName, isAdmin }, account: store.publicAccount(me.user.id) });
      }
      if (isLibraryRoute(route)) return handleLibrary(req, res, route, { haUserId: me.user.id, deviceName: me.displayName }, { library, trailers });
      if (route === '/api/accounts' || route.startsWith('/api/accounts/')) {
        const r = await accounts.http(route, req.method ?? 'GET', me.user);
        return json(res, r.status, r.body);
      }
      if (route.startsWith('/art/')) {
        const r = parseArtRequest(route, new URL(req.url ?? '/', 'http://localhost').searchParams);
        if (!r) return json(res, 404, { error: 'not_found' });
        const cred = store.token(me.user.id);
        if (!cred) return json(res, 401, { error: 'not_linked' });
        try {
          const img = await artwork.get(r, { token: cred.token, haUserId: me.user.id, deviceName: me.displayName });
          const etag = `"${img.key}"`;
          const headers = {
            'content-type': img.contentType,
            'cache-control': img.immutable ? 'private, max-age=31536000, immutable' : 'private, max-age=3600',
            etag,
            'x-cache': img.source,
          };
          if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
          res.writeHead(200, { ...headers, 'content-length': img.body.length }).end(img.body);
        } catch (err) {
          const status = err instanceof JellyfinError ? (err.kind === 'not_found' ? 404 : err.kind === 'no_server' ? 503 : 502) : 500;
          log.debug(`artwork ${r.itemId}/${r.type}: ${(err as Error).message}`);
          json(res, status, { error: err instanceof JellyfinError ? err.kind : 'error' });
        }
        return;
      }
      return json(res, 404, { error: 'not_found' });
    }
    await serveStatic(opts.webDir, route, res);
  };

  const server = http.createServer((req, res) => {
    if (!requestAllowed(req, ingress)) {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('forbidden');
      return;
    }
    handle(req, res).catch((err: Error) => {
      log.error(`${routePath(req)}: ${err.message}`);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const user = upgradeRoute(req, ingress) ? identify(req, ingress) : null;
    if (!user) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => hub.attach(ws, user));
  });

  await new Promise<void>((resolve) => server.listen(opts.port, opts.host ?? '0.0.0.0', resolve));
  const port = (server.address() as AddressInfo).port;
  log.info(`Jamfin ${VERSION} listening on :${port}${ingress.dev ? ' (dev: all clients allowed)' : ''}`);
  const guests = opts.guest
    ? await startGuestServer({ ...opts.guest, webDir: opts.webDir, ...(opts.host ? { host: opts.host } : {}) })
    : null;
  if (guests) {
    const guestNight = new GuestNight({
      engine: hub.nightRoom.engine,
      guests,
      access: (haUserId, deviceName) => library.context({ haUserId, deviceName }),
      art: async (haUserId, deviceName, itemId, width) => {
        const cred = store.token(haUserId);
        if (!cred) return null;
        const img = await artwork.get({ itemId, type: 'Primary', width: bucketWidth(width ?? 360), tag: '' }, { token: cred.token, haUserId, deviceName });
        return { body: img.body, contentType: img.contentType };
      },
    });
    hub.onNightChange = () => guestNight.changed();
    hub.nightCommand = (viewer, msg) => guestNight.command(viewer, msg);
  }

  // Connect in the background; HA may not be reachable yet.
  void ha.connectWithRetry().catch((err: Error) => log.error(`giving up on HA: ${err.message}`));

  return {
    port,
    ha,
    store,
    hub,
    users,
    jellyfin,
    artwork,
    accounts,
    library,
    jamfinEvents,
    guests,
    tvs: () => tvs,
    close: async () => {
      if (registryTimer) clearTimeout(registryTimer);
      accounts.close();
      hub.close();
      ha.close();
      wss.close();
      await guests?.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
