// Movie night guest listener: its own HTTP + websocket server on the guest port (8098), reached through the owner's
// public reverse proxy, which forwards only /j/. NOT behind HA ingress: nothing here reads X-Remote-User-* or any
// other identity header; the only credential is the one-night link token in the path (+ the seat cookie).
// Routes (GET only): /j/<token> (guest page), /j/<token>/art/<id> (posters of tonight's films only), /j/<token>/ws
// (websocket), /j/assets/* + /j/fonts/* (the built guest page's files). Everything else: 404.
// Tokens never reach the log: log lines name links by their short id (g1, g2, ...).
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { isIP, type AddressInfo } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { log } from '../log.js';
import type { NightFilmView, NightView } from '../night/protocol.js';
import { GUEST_MESSAGE_TYPES, type GuestBridgeProvider, type GuestClientMessage, type GuestGameBridge, type GuestSeat } from './bridge.js';
import { GuestLinks, LINK_TTL_MS, TOKEN_RE, type GuestLink } from './links.js';
import { clientAddress, RateLimiter, viaHttps } from './limits.js';
import type { GuestPageMessage, GuestServerMessage } from './protocol.js';

export const GUEST_PORT = 8098;
export const SEAT_COOKIE = 'jamfin_seat';
/** Live links per night (a new one beyond this revokes the oldest). */
export const MAX_LINKS_PER_NIGHT = 5;
export const NAME_MAX = 20;

export interface GuestLimits {
  /** Joins per client address per window. */
  joinsPerIp: number;
  /** Joins per link per window. */
  joinsPerLink: number;
  joinWindowMs: number;
  /** Requests with an unknown / expired token per client address per window (then 429 for everything). */
  badTokensPerIp: number;
  badTokenWindowMs: number;
  /** Open websockets per client address and per link. */
  socketsPerIp: number;
  socketsPerLink: number;
  /** Messages per websocket per second (over: rate_limited replies). */
  messagesPerSecond: number;
  /** Poster requests per client address per minute. */
  artPerMinute: number;
}

// Guests at a movie night sit in one room on the same Wi-Fi: through the public proxy they all share ONE client
// address. Per-address limits are sized for a full room (12 players, reloads, everyone browsing posters), not for one
// person: at 600 posters a minute per address, six guests scrolling the grid ran the limit dry and every poster after
// that failed (0.2.1).
export const DEFAULT_LIMITS: GuestLimits = {
  joinsPerIp: 24,
  joinsPerLink: 30,
  joinWindowMs: 10 * 60_000,
  badTokensPerIp: 20,
  badTokenWindowMs: 10 * 60_000,
  socketsPerIp: 24,
  socketsPerLink: 40,
  messagesPerSecond: 10,
  artPerMinute: 3000,
};

/** Guest film pages: at most this many per guest.films (no limit = the whole list, older pages). */
export const FILMS_PAGE_MAX = 100;
/** Poster widths a guest page may ask for (?w=); anything else snaps to the nearest one. */
export const GUEST_ART_WIDTHS = [160, 240, 360, 600] as const;
export const GUEST_ART_DEFAULT = 360;

/** The ?w= of a guest poster request → one of GUEST_ART_WIDTHS (default 360, the size before 0.2.1). */
export function guestArtWidth(raw: string | null): number {
  const w = Number(raw);
  if (!raw || !Number.isFinite(w) || w <= 0) return GUEST_ART_DEFAULT;
  return GUEST_ART_WIDTHS.find((x) => x >= w) ?? GUEST_ART_WIDTHS[GUEST_ART_WIDTHS.length - 1]!;
}

/** One page of tonight's films for guest.films: title search, start, limit (≤ FILMS_PAGE_MAX; none = all). */
export function filmsPage(all: NightFilmView[], m: Record<string, unknown>): { films: NightFilmView[]; start: number; total: number } {
  const q = (typeof m.query === 'string' ? m.query : '').trim().toLowerCase().slice(0, 100);
  const list = q ? all.filter((f) => f.title.toLowerCase().includes(q)) : all;
  const start = Number.isInteger(m.start) && (m.start as number) >= 0 ? (m.start as number) : 0;
  const limit = Number.isInteger(m.limit) && (m.limit as number) > 0 ? Math.min(m.limit as number, FILMS_PAGE_MAX) : list.length;
  return { films: list.slice(start, start + limit), start, total: list.length };
}

export interface GuestServerOptions {
  port: number;
  host?: string;
  /** Public origin the links use (add-on option guest_base_url, e.g. https://night.example.com). Empty = the
   *  listener runs but no links can be made. */
  baseUrl: string;
  /** The built web app (web/dist: guest.html, assets/, fonts/). */
  webDir: string;
  /** The reverse proxy's address (option guest_trusted_proxy): only then is X-Forwarded-For used. */
  trustedProxy?: string;
  bridgeFor?: GuestBridgeProvider;
  limits?: Partial<GuestLimits>;
  now?: () => number;
  /** Expiry sweep interval (default 30 s). */
  sweepMs?: number;
}

export class GuestLinkError extends Error {
  constructor(readonly code: 'no_base_url' | 'no_night') {
    super(code);
  }
}

export interface GuestService {
  port: number;
  /** For the host only (the hub calls this from an HA user's command): a new one-night link. */
  createGuestLink(nightId: string): { url: string; expiresAt: string };
  /** The night ended or the host took the links back: every link of that night stops, guests see "over". */
  revokeGuestLinks(nightId: string): void;
  /** Wire the engine (the hub: nightId → bridge while that night runs). */
  setBridgeProvider(fn: GuestBridgeProvider): void;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** The public origin of a base URL ('' when unset or not http(s)). */
export function baseOrigin(baseUrl: string): string {
  if (!baseUrl) return '';
  try {
    const u = new URL(baseUrl);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch {
    return '';
  }
}

/** Security headers on every guest response. */
export function securityHeaders(origin: string, https: boolean): Record<string, string> {
  const ws = origin ? ` ${origin.replace(/^http/, 'ws')}` : '';
  return {
    'content-security-policy':
      `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'${ws}; ` +
      `base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'`,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    ...(https ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  };
}

/** A guest name: trimmed, control characters out, spaces collapsed, 1–20 characters; null = invalid. */
export function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  return s.length >= 1 && [...s].length <= NAME_MAX ? s : null;
}

const FILM_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Only the fields a guest may see (whatever the engine passes in). */
function filmOut(f: NightFilmView): NightFilmView {
  return {
    id: String(f.id),
    title: String(f.title ?? ''),
    year: typeof f.year === 'number' ? f.year : null,
    runtimeMin: typeof f.runtimeMin === 'number' ? f.runtimeMin : null,
    officialRating: typeof f.officialRating === 'string' ? f.officialRating : null,
    communityScore: typeof f.communityScore === 'number' ? f.communityScore : null,
    genres: Array.isArray(f.genres) ? f.genres.filter((g) => typeof g === 'string').slice(0, 8) : [],
    // The guest grid never shows the overview: it was ~70 % of a film page's bytes.
    overview: null,
  };
}

function cookieOf(req: http.IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Validate a player message from a guest; null = refuse. `id` is dropped. */
export function guestMessage(m: Record<string, unknown>): GuestClientMessage | null {
  const side = m.side === 0 || m.side === 1 ? m.side : null;
  const filmId = typeof m.filmId === 'string' && FILM_ID.test(m.filmId) ? m.filmId : null;
  switch (m.type) {
    case 'night2.leave':
    case 'night2.view':
    case 'night2.heartbeat':
      return { type: m.type };
    case 'night2.rename': {
      const name = cleanName(m.name);
      return name ? { type: 'night2.rename', name } : null;
    }
    case 'night2.pick':
    case 'night2.unpick':
      return filmId ? { type: m.type, filmId } : null;
    case 'night2.vote':
      return side === null ? null : { type: 'night2.vote', side };
    case 'night2.react':
      return side !== null && Number.isInteger(m.emoji) && (m.emoji as number) >= 0 && (m.emoji as number) < 16
        ? { type: 'night2.react', side, emoji: m.emoji as number }
        : null;
    default:
      return null;
  }
}

interface Conn {
  ws: WebSocket;
  link: GuestLink;
  ip: string;
  seatKey: string | null;
  seat: GuestSeat | null;
  unsub: (() => void) | null;
  messages: RateLimiter;
}

export async function startGuestServer(opts: GuestServerOptions): Promise<GuestService> {
  const now = opts.now ?? Date.now;
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const origin = baseOrigin(opts.baseUrl);
  if (opts.baseUrl && !origin) log.warn('guest_base_url is not an http(s) URL: guest links are off');
  if (opts.trustedProxy && !isIP(opts.trustedProxy.trim())) log.warn('guest_trusted_proxy is not a single IP address: ignored');
  const trustedProxy = opts.trustedProxy && isIP(opts.trustedProxy.trim()) ? opts.trustedProxy.trim() : undefined;
  let bridgeFor: GuestBridgeProvider = opts.bridgeFor ?? (() => null);
  const links = new GuestLinks(now);
  /** Seat key → name, per link (a reload rejoins with it). */
  const seats = new Map<string, Map<string, string>>();
  const conns = new Set<Conn>();
  const seatSecret = randomBytes(32);
  const joinsIp = new RateLimiter(limits.joinsPerIp, limits.joinWindowMs, now);
  const joinsLink = new RateLimiter(limits.joinsPerLink, limits.joinWindowMs, now);
  const badTokens = new RateLimiter(limits.badTokensPerIp, limits.badTokenWindowMs, now);
  const art = new RateLimiter(limits.artPerMinute, 60_000, now);
  const webDir = path.resolve(opts.webDir);

  const seatKeyOf = (link: GuestLink, cookie: string | null) =>
    cookie && TOKEN_RE.test(cookie) ? createHmac('sha256', seatSecret).update(`${link.nightId}\n${cookie}`).digest('base64url').slice(0, 32) : null;

  const headers = (req: http.IncomingMessage, extra: Record<string, string | number> = {}) => ({
    ...securityHeaders(origin, viaHttps(req, opts.baseUrl)),
    ...extra,
  });
  const text = (req: http.IncomingMessage, res: http.ServerResponse, status: number, body: string) =>
    res.writeHead(status, headers(req, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })).end(body);
  const over = (req: http.IncomingMessage, res: http.ServerResponse, status: number) =>
    res
      .writeHead(status, headers(req, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }))
      .end(
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<title>Movie night</title><p>This movie night link has ended or does not exist. Ask the host for a new one.</p>',
      );

  /** The live link of a token, the bridge of its night, or why not. Counts unknown tokens per client address. */
  const resolve = (token: string, ip: string): { link: GuestLink; bridge: GuestGameBridge } | 'limited' | 'unknown' | 'ended' => {
    if (!badTokens.allowed(ip)) return 'limited';
    const link = links.find(token);
    if (!link) {
      badTokens.hit(ip);
      return 'unknown';
    }
    const bridge = bridgeFor(link.nightId);
    if (!bridge) {
      endLinks([link.id]);
      return 'ended';
    }
    return { link, bridge };
  };

  const serveFile = async (req: http.IncomingMessage, res: http.ServerResponse, dir: 'assets' | 'fonts', name: string) => {
    const type = MIME[path.extname(name)];
    if (!type || !/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) return text(req, res, 404, 'not found');
    try {
      const body = await readFile(path.join(webDir, dir, name));
      res.writeHead(200, headers(req, { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable', 'content-length': body.length })).end(body);
    } catch {
      text(req, res, 404, 'not found');
    }
  };

  const servePage = async (req: http.IncomingMessage, res: http.ServerResponse, link: GuestLink, token: string) => {
    let body: Buffer;
    try {
      body = await readFile(path.join(webDir, 'guest.html'));
    } catch {
      return text(req, res, 503, 'guest page not built');
    }
    const extra: Record<string, string | number> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    const cookie = cookieOf(req, SEAT_COOKIE);
    if (!cookie || !TOKEN_RE.test(cookie)) {
      const maxAge = Math.max(1, Math.ceil((link.expiresAt - now()) / 1000));
      extra['set-cookie'] =
        `${SEAT_COOKIE}=${randomBytes(32).toString('base64url')}; Path=/j/${token}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict` +
        (viaHttps(req, opts.baseUrl) ? '; Secure' : '');
    }
    res.writeHead(200, headers(req, extra)).end(body);
  };

  const serveArt = async (req: http.IncomingMessage, res: http.ServerResponse, bridge: GuestGameBridge, id: string, ip: string, width: number) => {
    if (!FILM_ID.test(id)) return text(req, res, 404, 'not found');
    if (!art.hit(ip)) return text(req, res, 429, 'too many requests');
    const films = await bridge.filmsTonight();
    if (!films.some((f) => f.id === id)) return text(req, res, 404, 'not found');
    const img = await bridge.artFor(id, width).catch(() => null);
    if (!img || !/^image\/[a-z0-9.+-]+$/i.test(img.contentType)) return text(req, res, 404, 'not found');
    res
      .writeHead(200, headers(req, { 'content-type': img.contentType, 'cache-control': 'private, max-age=86400, immutable', 'content-length': img.body.length }))
      .end(img.body);
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (req.method !== 'GET') return text(req, res, 405, 'method not allowed');
    let pathname: string;
    let width = GUEST_ART_DEFAULT;
    try {
      const u = new URL(req.url ?? '/', 'http://guest');
      pathname = u.pathname;
      width = guestArtWidth(u.searchParams.get('w'));
    } catch {
      return text(req, res, 400, 'bad request');
    }
    const ip = clientAddress(req, trustedProxy);
    const file = /^\/j\/(assets|fonts)\/([^/]+)$/.exec(pathname);
    if (file) return serveFile(req, res, file[1] as 'assets' | 'fonts', file[2]!);
    const m = /^\/j\/([^/]+)(\/|\/art\/([^/]+)|\/ws)?$/.exec(pathname);
    if (!m) return text(req, res, 404, 'not found');
    const token = m[1]!;
    const r = resolve(token, ip);
    if (r === 'limited') return text(req, res, 429, 'too many requests');
    if (r === 'unknown' || r === 'ended') return over(req, res, r === 'ended' ? 410 : 404);
    if (m[2] === '/') return res.writeHead(308, headers(req, { location: `/j/${token}`, 'cache-control': 'no-store' })).end();
    if (m[2] === '/ws') return text(req, res, 426, 'websocket only');
    // Posters carry an image extension (<id>.jpg) so proxies and CrowdSec count them as static files, not pages.
    if (m[3] !== undefined) return serveArt(req, res, r.bridge, m[3].replace(/\.(jpe?g|webp|png)$/i, ''), ip, width);
    return servePage(req, res, r.link, token);
  };

  // ---------- websocket ----------
  const send = (c: Conn, msg: GuestServerMessage) => {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  };
  const reply = (c: Conn, id: unknown, r: { ok: true; data?: unknown } | { ok: false; code: string }) => {
    if (typeof id !== 'number' && typeof id !== 'string') return;
    send(c, r.ok ? { type: 'result', id, ok: true, ...(r.data !== undefined ? { data: r.data } : {}) } : { type: 'result', id, ok: false, code: r.code });
  };
  const unbind = (c: Conn) => {
    c.unsub?.();
    c.unsub = null;
    c.seat = null;
  };
  const bind = (c: Conn, bridge: GuestGameBridge, seat: GuestSeat) => {
    unbind(c);
    c.seat = seat;
    send(c, { type: 'guest.joined', name: seat.name });
    c.unsub = bridge.onView(seat, (view: NightView) => {
      if (view.phase === 'idle') {
        send(c, { type: 'guest.ended' });
        c.ws.close(4000, 'ended');
        return;
      }
      if (!view.me) {
        // The host took this guest out: say so once, forget the seat (a reload asks for a name, and the engine
        // refuses this seat again with `gone`).
        if (c.seatKey) seatMap(c.link).delete(c.seatKey);
        unbind(c);
        send(c, { type: 'guest.out' });
        return;
      }
      send(c, { type: 'night2', view });
    });
  };
  const seatMap = (link: GuestLink) => {
    let m = seats.get(link.id);
    if (!m) seats.set(link.id, (m = new Map()));
    return m;
  };

  const onMessage = async (c: Conn, raw: string) => {
    let m: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      m = v as Record<string, unknown>;
    } catch {
      return;
    }
    const id = m.id;
    if (!c.messages.hit('m')) return reply(c, id, { ok: false, code: 'rate_limited' });
    try {
      await dispatch(c, m, id);
    } catch (err) {
      log.warn(`guest link ${c.link.id}: ${(err as Error).message}`);
      reply(c, id, { ok: false, code: 'error' });
    }
  };

  const dispatch = async (c: Conn, m: Record<string, unknown>, id: unknown) => {
    const bridge = links.get(c.link.id) ? bridgeFor(c.link.nightId) : null;
    if (!bridge) {
      send(c, { type: 'guest.ended' });
      c.ws.close(4000, 'ended');
      return;
    }
    const type = m.type as GuestPageMessage['type'] | string;
    if (type === 'guest.join') {
      if (c.seat) return reply(c, id, { ok: true, data: { name: c.seat.name } });
      const name = cleanName(m.name);
      if (!name) return reply(c, id, { ok: false, code: 'name' });
      if (!c.seatKey) return reply(c, id, { ok: false, code: 'cookies' });
      if (!joinsIp.allowed(c.ip) || !joinsLink.allowed(c.link.id)) return reply(c, id, { ok: false, code: 'rate_limited' });
      joinsIp.hit(c.ip);
      joinsLink.hit(c.link.id);
      const r = await bridge.join(name, c.seatKey);
      if (!r.ok) return reply(c, id, r);
      seatMap(c.link).set(c.seatKey, r.seat.name);
      log.info(`guest link ${c.link.id}: player ${r.seat.playerId} joined`);
      reply(c, id, { ok: true, data: { name: r.seat.name } });
      return bind(c, bridge, r.seat);
    }
    if (!c.seat) return reply(c, id, { ok: false, code: 'not_joined' });
    if (type === 'guest.films') {
      // A page (the guest grid asks 60 at a time as it scrolls; search on the title), not the whole list: tonight can be
      // ~900 films, 640 KB in one frame before 0.2.1.
      const page = filmsPage(await bridge.filmsTonight(), m);
      return reply(c, id, { ok: true, data: { ...page, films: page.films.map(filmOut) } });
    }
    if (!(GUEST_MESSAGE_TYPES as readonly string[]).includes(String(type))) {
      return reply(c, id, { ok: false, code: String(type).startsWith('night2.host.') ? 'host_only' : 'bad_request' });
    }
    const msg = guestMessage(m);
    if (!msg) return reply(c, id, { ok: false, code: 'bad_request' });
    if (msg.type === 'night2.pick' && !(await bridge.filmsTonight()).some((f) => f.id === msg.filmId)) {
      return reply(c, id, { ok: false, code: 'unfit' });
    }
    const seat = c.seat;
    const r = await bridge.send(seat, msg);
    if (r.ok && msg.type === 'night2.leave') {
      if (c.seatKey) seatMap(c.link).delete(c.seatKey);
      unbind(c);
    } else if (r.ok && msg.type === 'night2.rename' && c.seatKey) {
      seatMap(c.link).set(c.seatKey, msg.name);
    }
    reply(c, id, r);
  };

  const attach = async (ws: WebSocket, link: GuestLink, bridge: GuestGameBridge, ip: string, seatKey: string | null) => {
    const c: Conn = { ws, link, ip, seatKey, seat: null, unsub: null, messages: new RateLimiter(limits.messagesPerSecond, 1000, now) };
    conns.add(c);
    // Messages wait for the rejoin below (one at a time, in order).
    let queue: Promise<void> = Promise.resolve();
    ws.on('message', (data) => {
      queue = queue.then(() => onMessage(c, String(data))).catch((err: Error) => log.warn(`guest link ${link.id}: ${err.message}`));
    });
    ws.on('close', () => {
      unbind(c);
      conns.delete(c);
    });
    ws.on('error', () => undefined);
    queue = queue.then(async () => {
      const known = seatKey ? seatMap(link).get(seatKey) : undefined;
      if (known && seatKey) {
        const r = await bridge.join(known, seatKey).catch(() => null);
        if (r?.ok) {
          send(c, { type: 'guest.hello', name: r.seat.name });
          return bind(c, bridge, r.seat);
        }
        seatMap(link).delete(seatKey);
      }
      send(c, { type: 'guest.hello', name: null });
    });
  };

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const refuse = (socket: Duplex, status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  const onUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://guest').pathname;
    } catch {
      /* refused below */
    }
    const m = /^\/j\/([^/]+)\/ws$/.exec(pathname);
    if (!m) return refuse(socket, '404 Not Found');
    // Same-origin only (no cross-site websocket hijacking): the browser's Origin must be the public origin or this host.
    const reqOrigin = req.headers.origin ?? '';
    let sameHost = false;
    try {
      sameHost = !!reqOrigin && new URL(reqOrigin).host === req.headers.host;
    } catch {
      /* bad origin */
    }
    if (!(sameHost || (origin && reqOrigin === origin))) return refuse(socket, '403 Forbidden');
    const ip = clientAddress(req, trustedProxy);
    const r = resolve(m[1]!, ip);
    if (r === 'limited') return refuse(socket, '429 Too Many Requests');
    if (r === 'unknown') return refuse(socket, '404 Not Found');
    if (r === 'ended') return refuse(socket, '410 Gone');
    const open = [...conns];
    if (open.filter((c) => c.ip === ip).length >= limits.socketsPerIp || open.filter((c) => c.link.id === r.link.id).length >= limits.socketsPerLink) {
      return refuse(socket, '429 Too Many Requests');
    }
    const seatKey = seatKeyOf(r.link, cookieOf(req, SEAT_COOKIE));
    wss.handleUpgrade(req, socket, head, (ws) => void attach(ws, r.link, r.bridge, ip, seatKey));
  };

  const endLinks = (ids: string[]) => {
    if (!ids.length) return;
    for (const id of ids) {
      links.revoke(id);
      seats.delete(id);
      log.info(`guest link ${id} ended`);
    }
    for (const c of [...conns]) {
      if (!ids.includes(c.link.id)) continue;
      send(c, { type: 'guest.ended' });
      unbind(c);
      c.ws.close(4000, 'ended');
    }
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: Error) => {
      log.error(`guest request failed: ${err.message}`);
      if (!res.headersSent) res.writeHead(500, securityHeaders(origin, false)).end();
    });
  });
  server.on('upgrade', onUpgrade);
  server.on('clientError', (_err, socket) => socket.destroy());

  const sweep = setInterval(() => {
    endLinks(links.sweep());
    endLinks(links.live().filter((l) => !bridgeFor(l.nightId)).map((l) => l.id));
    for (const id of seats.keys()) if (!links.get(id)) seats.delete(id);
  }, opts.sweepMs ?? 30_000);
  sweep.unref();

  await new Promise<void>((resolveListen) => server.listen(opts.port, opts.host ?? '0.0.0.0', resolveListen));
  const port = (server.address() as AddressInfo).port;
  log.info(`movie night guest links listening on :${port}${origin ? '' : ' (no guest_base_url: links are off)'}`);

  return {
    port,
    createGuestLink(nightId: string) {
      if (!origin) throw new GuestLinkError('no_base_url');
      if (!bridgeFor(nightId)) throw new GuestLinkError('no_night');
      const mine = links.live().filter((l) => l.nightId === nightId).sort((a, b) => a.createdAt - b.createdAt);
      if (mine.length >= MAX_LINKS_PER_NIGHT) endLinks(mine.slice(0, mine.length - MAX_LINKS_PER_NIGHT + 1).map((l) => l.id));
      const { token, link } = links.create(nightId, LINK_TTL_MS);
      log.info(`guest link ${link.id} made for a night`);
      return { url: `${origin}/j/${token}`, expiresAt: new Date(link.expiresAt).toISOString() };
    },
    revokeGuestLinks(nightId: string) {
      endLinks(links.live().filter((l) => l.nightId === nightId).map((l) => l.id));
      links.revokeNight(nightId);
    },
    setBridgeProvider(fn: GuestBridgeProvider) {
      bridgeFor = fn;
    },
    close: async () => {
      clearInterval(sweep);
      for (const c of conns) c.ws.terminate();
      wss.close();
      await new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      });
    },
  };
}
