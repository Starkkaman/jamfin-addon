// Movie night guest listener: link tokens (entropy, expiry, revoke, constant-time path), rate limits, no ingress
// trust, the poster allow-list, security headers, seats over the websocket (reload keeps the seat), no tokens in logs.
import { readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { GuestLinks, LINK_TTL_MS, newToken, TOKEN_RE } from '../src/guest/links.js';
import { clientAddress, RateLimiter, viaHttps } from '../src/guest/limits.js';
import { cleanName, filmsPage, FILMS_PAGE_MAX, GuestLinkError, guestArtWidth, guestMessage, SEAT_COOKIE, startGuestServer, type GuestLimits, type GuestService } from '../src/guest/server.js';
import type { NightFilmView } from '../src/night/protocol.js';
import type { GuestServerMessage } from '../src/guest/protocol.js';
import { DEMO_FILMS, FakeBridge, OFF_THEME_ID } from './guest-fake.js';
import { tempDir, until } from './helpers.js';

const timing = vi.hoisted(() => ({ calls: 0 }));
vi.mock('node:crypto', async (orig) => {
  const real = await orig<typeof import('node:crypto')>();
  return {
    ...real,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      timing.calls++;
      return real.timingSafeEqual(a, b);
    },
  };
});

describe('tokens and links', () => {
  it('makes 256-bit base64url tokens that never repeat', () => {
    const tokens = Array.from({ length: 2000 }, newToken);
    expect(new Set(tokens).size).toBe(tokens.length);
    for (const t of tokens.slice(0, 50)) {
      expect(t).toMatch(TOKEN_RE);
      expect(Buffer.from(t, 'base64url')).toHaveLength(32);
    }
    // Bit balance over 2000 × 256 bits: a broken generator (constant, counter, short) lands far from 50 %.
    let ones = 0;
    for (const t of tokens) for (const byte of Buffer.from(t, 'base64url')) ones += byte.toString(2).split('1').length - 1;
    expect(ones / (tokens.length * 256)).toBeGreaterThan(0.49);
    expect(ones / (tokens.length * 256)).toBeLessThan(0.51);
  });

  it('expires after 6 h at most, revokes, and refuses malformed tokens', () => {
    let t = 1_000_000;
    const links = new GuestLinks(() => t);
    const a = links.create('n1');
    const b = links.create('n1', 24 * LINK_TTL_MS);
    const c = links.create('n2', 60_000);
    expect(a.link.expiresAt - a.link.createdAt).toBe(LINK_TTL_MS);
    expect(b.link.expiresAt - b.link.createdAt).toBe(LINK_TTL_MS);
    expect(links.find(a.token)?.id).toBe(a.link.id);
    expect(links.find(a.token.slice(0, -1) + (a.token.endsWith('A') ? 'B' : 'A'))).toBeNull();
    expect(links.find('')).toBeNull();
    expect(links.find('../../etc/passwd')).toBeNull();
    t += 60_000;
    expect(links.find(c.token)).toBeNull();
    expect(links.sweep()).toEqual([c.link.id]);
    expect(links.revoke(a.link.id)).toBe(true);
    expect(links.find(a.token)).toBeNull();
    expect(links.revokeNight('n1')).toEqual([b.link.id]);
    expect(links.find(b.token)).toBeNull();
    const d = links.create('n3');
    t += LINK_TTL_MS;
    expect(links.find(d.token)).toBeNull();
  });

  it('compares against every live link, hit or miss, well-formed or not (no early exit)', () => {
    const links = new GuestLinks();
    const made = [links.create('n'), links.create('n'), links.create('n')];
    for (const probe of [made[0]!.token, made[2]!.token, newToken(), 'short', 'x'.repeat(500)]) {
      timing.calls = 0;
      links.find(probe);
      expect(timing.calls).toBe(3);
    }
  });
});

describe('limits', () => {
  it('counts hits in a sliding window', () => {
    let t = 0;
    const rl = new RateLimiter(2, 1000, () => t);
    expect([rl.hit('a'), rl.hit('a'), rl.hit('a'), rl.hit('b')]).toEqual([true, true, false, true]);
    t = 1001;
    expect(rl.hit('a')).toBe(true);
  });

  const req = (peer: string, headers: Record<string, string> = {}) => ({ socket: { remoteAddress: peer }, headers }) as unknown as IncomingMessage;
  it('takes X-Forwarded-For only from the trusted proxy, rightmost entry', () => {
    const xff = { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' };
    expect(clientAddress(req('198.51.100.1', xff), undefined)).toBe('198.51.100.1');
    expect(clientAddress(req('198.51.100.1', xff), '198.51.100.2')).toBe('198.51.100.1');
    expect(clientAddress(req('::ffff:198.51.100.2', xff), '198.51.100.2')).toBe('198.51.100.7');
    expect(clientAddress(req('198.51.100.2', { 'x-forwarded-for': 'not an address' }), '198.51.100.2')).toBe('198.51.100.2');
  });

  it('knows https from X-Forwarded-Proto, else the base URL', () => {
    expect(viaHttps(req('x', { 'x-forwarded-proto': 'https' }), 'http://a')).toBe(true);
    expect(viaHttps(req('x', { 'x-forwarded-proto': 'http' }), 'https://a')).toBe(false);
    expect(viaHttps(req('x'), 'https://a')).toBe(true);
  });

  it('cleans names and guest messages', () => {
    expect(cleanName('  Ada \u0007 Lovelace ')).toBe('Ada Lovelace');
    expect(cleanName('')).toBeNull();
    expect(cleanName('x'.repeat(21))).toBeNull();
    expect(cleanName(42)).toBeNull();
    expect(guestMessage({ type: 'night2.vote', side: 1, id: 3 })).toEqual({ type: 'night2.vote', side: 1 });
    expect(guestMessage({ type: 'night2.vote', side: 2 })).toBeNull();
    expect(guestMessage({ type: 'night2.pick', filmId: '../x' })).toBeNull();
    expect(guestMessage({ type: 'night2.host.end' })).toBeNull();
  });
});

describe('guest listener', () => {
  const BASE = 'https://night.example.com';
  let dir: string;
  let bridge: FakeBridge;
  let svc: GuestService;
  let nightLive: boolean;
  let logged: string[];
  const sockets: WebSocket[] = [];

  const start = async (opts: { baseUrl?: string; trustedProxy?: string; limits?: Partial<GuestLimits>; now?: () => number; sweepMs?: number } = {}) => {
    svc = await startGuestServer({
      port: 0,
      host: '127.0.0.1',
      baseUrl: opts.baseUrl ?? BASE,
      webDir: dir,
      bridgeFor: (id) => (id === 'night-1' && nightLive ? bridge : null),
      sweepMs: opts.sweepMs ?? 50,
      ...(opts.trustedProxy ? { trustedProxy: opts.trustedProxy } : {}),
      ...(opts.limits ? { limits: opts.limits } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    });
  };
  const local = (url: string) => `http://127.0.0.1:${svc.port}${new URL(url).pathname}`;
  const tokenOf = (url: string) => new URL(url).pathname.split('/')[2]!;
  const get = (p: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${svc.port}${p}`, { headers, redirect: 'manual' });
  const seatCookie = async (link: string, headers: Record<string, string> = {}) => {
    const res = await fetch(local(link), { headers });
    return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  };

  const connect = (link: string, opts: { cookie?: string; origin?: string; headers?: Record<string, string> } = {}) => {
    const ws = new WebSocket(`ws://127.0.0.1:${svc.port}/j/${tokenOf(link)}/ws`, {
      headers: { origin: opts.origin ?? BASE, ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
    });
    sockets.push(ws);
    const msgs: GuestServerMessage[] = [];
    ws.on('message', (d) => msgs.push(JSON.parse(String(d)) as GuestServerMessage));
    let n = 0;
    const opened = new Promise<number>((resolve) => {
      ws.once('open', () => resolve(101));
      ws.once('unexpected-response', (_r, res) => resolve(res.statusCode ?? 0));
      ws.once('error', () => resolve(0));
    });
    const call = async (m: Record<string, unknown>) => {
      await opened;
      await until(() => msgs.find((x) => x.type === 'guest.hello'));
      const id = ++n;
      ws.send(JSON.stringify({ ...m, id }));
      return until(() => msgs.find((x) => x.type === 'result' && x.id === id)) as Promise<Extract<GuestServerMessage, { type: 'result' }>>;
    };
    return { ws, msgs, call, opened };
  };

  beforeEach(async () => {
    dir = await tempDir();
    await mkdir(path.join(dir, 'assets'));
    await mkdir(path.join(dir, 'fonts'));
    await writeFile(path.join(dir, 'guest.html'), '<!doctype html><title>Movie night</title>');
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Jamfin panel</title>');
    await writeFile(path.join(dir, 'assets', 'guest-abc.js'), 'console.log(1)');
    await writeFile(path.join(dir, 'fonts', 'jost.woff2'), 'font');
    bridge = new FakeBridge();
    nightLive = true;
    logged = [];
    process.env.JAMFIN_LOG_LEVEL = 'debug';
    for (const fn of ['log', 'error', 'warn', 'info'] as const) {
      vi.spyOn(console, fn).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')));
    }
  });

  afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await svc?.close();
    process.env.JAMFIN_LOG_LEVEL = 'error';
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('makes links only with a base URL and a running night', async () => {
    await start();
    const link = svc.createGuestLink('night-1');
    expect(link.url).toMatch(/^https:\/\/night\.example\.com\/j\/[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(link.expiresAt) - Date.now()).toBeLessThanOrEqual(LINK_TTL_MS);
    expect(() => svc.createGuestLink('night-2')).toThrow(GuestLinkError);
    await svc.close();
    await start({ baseUrl: '' });
    expect(() => svc.createGuestLink('night-1')).toThrow('no_base_url');
  });

  it('serves the guest page with a seat cookie and the security headers', async () => {
    await start();
    const { url } = svc.createGuestLink('night-1');
    const res = await fetch(local(url));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Movie night');
    const h = res.headers;
    expect(h.get('content-security-policy')).toContain("default-src 'self'");
    expect(h.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(h.get('content-security-policy')).toContain('wss://night.example.com');
    expect(h.get('referrer-policy')).toBe('no-referrer');
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(h.get('cache-control')).toBe('no-store');
    const cookie = h.get('set-cookie')!;
    expect(cookie).toMatch(new RegExp(`^${SEAT_COOKIE}=[A-Za-z0-9_-]{43}; Path=/j/${tokenOf(url)}; Max-Age=\\d+; HttpOnly; SameSite=Strict; Secure$`));
    // Plain http at the proxy: no Secure (the browser would drop the cookie).
    expect((await fetch(local(url), { headers: { 'x-forwarded-proto': 'http' } })).headers.get('set-cookie')).not.toContain('Secure');
    // A browser that already has a seat cookie keeps it.
    expect((await fetch(local(url), { headers: { cookie: cookie.split(';')[0]! } })).headers.get('set-cookie')).toBeNull();
    // Trailing slash → the canonical page URL (relative assets resolve under /j/).
    const slash = await get(`/j/${tokenOf(url)}/`);
    expect(slash.status).toBe(308);
    // Page files under /j/ only.
    expect((await get('/j/assets/guest-abc.js')).status).toBe(200);
    expect((await get('/j/assets/guest-abc.js')).headers.get('content-security-policy')).toContain("default-src 'self'");
    expect((await get('/j/fonts/jost.woff2')).status).toBe(200);
    for (const p of ['/j/assets/..%2fguest.html', '/j/assets/.hidden.js', '/j/assets/x.html', '/assets/guest-abc.js', '/guest.html']) {
      expect((await get(p)).status, p).toBe(404);
    }
    expect((await fetch(local(url), { method: 'POST' })).status).toBe(405);
  });

  it('trusts no ingress identity and serves nothing outside /j/', async () => {
    await start();
    const ha = { 'x-remote-user-id': 'abc', 'x-remote-user-name': 'admin', 'x-remote-user-display-name': 'Admin', 'x-ingress-path': '/api/hassio_ingress/x' };
    for (const p of ['/', '/index.html', '/api/me', '/api/health', '/api/ws', '/api/accounts', '/api/library/views', '/art/x/Primary', '/api/hassio_ingress/x/api/me']) {
      const res = await get(p, ha);
      expect(res.status, p).toBe(404);
      expect(await res.text()).not.toContain('Jamfin panel');
    }
    const ws = new WebSocket(`ws://127.0.0.1:${svc.port}/api/ws`, { headers: { ...ha, origin: BASE } });
    sockets.push(ws);
    const status = await new Promise<number>((r) => {
      ws.once('unexpected-response', (_q, res) => r(res.statusCode ?? 0));
      ws.once('open', () => r(101));
      ws.once('error', () => r(0));
    });
    expect(status).not.toBe(101);
    // And the code never looks at those headers or the HA user module.
    const src = await readFile(new URL('../src/guest/server.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/headers\[['"]x-remote|headers\.x-remote|from '\.\.\/user\.js'|identify\(/i);
  });

  it('rate-limits unknown tokens per client address', async () => {
    await start({ limits: { badTokensPerIp: 3 } });
    const { url } = svc.createGuestLink('night-1');
    for (let i = 0; i < 3; i++) expect((await get(`/j/${newToken()}`)).status).toBe(404);
    expect((await get(`/j/${newToken()}`)).status).toBe(429);
    // Now even the right token waits (no oracle for guessing).
    expect((await fetch(local(url))).status).toBe(429);
  });

  it('proxies posters of tonight’s films only', async () => {
    await start();
    const { url } = svc.createGuestLink('night-1');
    const t = tokenOf(url);
    const ok = await get(`/j/${t}/art/${DEMO_FILMS[0]!.id}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('content-security-policy')).toContain("default-src 'self'");
    // With an image extension (static for CrowdSec / proxies) and a long cache.
    const ext = await get(`/j/${t}/art/${DEMO_FILMS[0]!.id}.jpg?w=240`);
    expect(ext.status).toBe(200);
    expect(ext.headers.get('cache-control')).toContain('max-age=86400');
    for (const id of [OFF_THEME_ID, '..%2F..%2Fapi', 'a'.repeat(65)]) expect((await get(`/j/${t}/art/${id}`)).status, id).toBe(404);
    expect(bridge.artRequests).toEqual([DEMO_FILMS[0]!.id, DEMO_FILMS[0]!.id]) // plain + .jpg: the extension is stripped before the lookup;
    expect((await get(`/j/${newToken()}/art/${DEMO_FILMS[0]!.id}`)).status).toBe(404);
  });

  it('serves a whole room of guests on one address (home Wi-Fi behind the proxy)', async () => {
    // 0.2.1: six guests on one Wi-Fi shared the per-address poster limit (600/min); browsing the grid ran it dry and
    // every poster after that failed. A full room (11 guests) joins, and 900 posters in a minute are still served.
    await start();
    const { url } = svc.createGuestLink('night-1');
    for (let i = 1; i <= 11; i++) {
      const g = connect(url, { cookie: await seatCookie(url) });
      expect(await g.call({ type: 'guest.join', name: `Guest ${i}` }), `guest ${i}`).toMatchObject({ ok: true });
    }
    const t = tokenOf(url);
    const status: number[] = [];
    for (let i = 0; i < 900; i += 50) {
      const batch = Array.from({ length: 50 }, (_, k) => get(`/j/${t}/art/${DEMO_FILMS[(i + k) % DEMO_FILMS.length]!.id}?w=240`).then((r) => r.status));
      status.push(...(await Promise.all(batch)));
    }
    expect(status.filter((x) => x !== 200)).toEqual([]);
  });

  it('pages tonight’s films for the grid and sizes posters by ?w=', async () => {
    await start();
    const { url } = svc.createGuestLink('night-1');
    const a = connect(url, { cookie: await seatCookie(url) });
    await a.call({ type: 'guest.join', name: 'Dot' });
    const all = (await a.call({ type: 'guest.films' })) as { ok: true; data: { films: NightFilmView[]; start: number; total: number } };
    expect(all.data.films.map((f) => f.id)).toEqual(DEMO_FILMS.map((f) => f.id));
    expect(all.data.films.every((f) => f.overview === null)).toBe(true);
    expect(await a.call({ type: 'guest.films', start: 1, limit: 2 })).toMatchObject({
      ok: true,
      data: { start: 1, total: DEMO_FILMS.length, films: DEMO_FILMS.slice(1, 3).map((f) => ({ id: f.id })) },
    });
    const q = DEMO_FILMS[2]!.title.slice(2, 8).toUpperCase();
    const found = (await a.call({ type: 'guest.films', query: q, limit: 60 })) as typeof all;
    expect(found.data.films.map((f) => f.id)).toContain(DEMO_FILMS[2]!.id);
    expect(found.data.total).toBe(DEMO_FILMS.filter((f) => f.title.toLowerCase().includes(q.toLowerCase())).length);
    const many = Array.from({ length: 300 }, (_, i) => ({ ...DEMO_FILMS[0]!, id: `x${i}`, title: `Film ${i}` }));
    expect(filmsPage(many, { limit: 1000 }).films).toHaveLength(FILMS_PAGE_MAX);
    expect(filmsPage(many, { start: 290, limit: 60 })).toMatchObject({ start: 290, total: 300 });
    expect(filmsPage(many, {}).films).toHaveLength(300);

    const t = tokenOf(url);
    const id = DEMO_FILMS[0]!.id;
    for (const [w, want] of [['240', 240], ['', 360], ['100', 160], ['5000', 600], ['abc', 360]] as const) {
      expect((await get(`/j/${t}/art/${id}${w ? `?w=${w}` : ''}`)).status).toBe(200);
      expect(bridge.artWidths.at(-1), w).toBe(want);
    }
    expect(guestArtWidth('361')).toBe(600);
  });

  it('seats a guest over the websocket; a reload keeps the seat', async () => {
    await start();
    const { url } = svc.createGuestLink('night-1');
    const cookie = await seatCookie(url);
    const a = connect(url, { cookie });
    expect(await a.opened).toBe(101);
    await until(() => a.msgs.find((m) => m.type === 'guest.hello'));
    expect(a.msgs[0]).toEqual({ type: 'guest.hello', name: null });
    expect((await a.call({ type: 'guest.films' })).ok).toBe(false);
    expect(await a.call({ type: 'guest.join', name: ' Dot ' })).toMatchObject({ ok: true, data: { name: 'Dot' } });
    await until(() => a.msgs.find((m) => m.type === 'night2'));
    const films = await a.call({ type: 'guest.films' });
    expect(films).toMatchObject({ ok: true, data: { total: DEMO_FILMS.length } });
    expect(await a.call({ type: 'night2.pick', filmId: DEMO_FILMS[1]!.id })).toMatchObject({ ok: true });
    expect(await a.call({ type: 'night2.pick', filmId: OFF_THEME_ID })).toMatchObject({ ok: false, code: 'unfit' });
    expect(await a.call({ type: 'night2.host.end' })).toMatchObject({ ok: false, code: 'host_only' });
    expect(await a.call({ type: 'night2.join' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await a.call({ type: 'night2.vote', side: 7 })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(bridge.sent.map((s) => s.msg.type)).toEqual(['night2.pick']);
    a.ws.close();
    await until(() => bridge.subscribers() === 0);
    // Reload: same cookie → same seat, no second player.
    const b = connect(url, { cookie });
    await until(() => b.msgs.find((m) => m.type === 'night2'));
    expect(b.msgs[0]).toEqual({ type: 'guest.hello', name: 'Dot' });
    expect(bridge.players).toHaveLength(1);
    const view = b.msgs.find((m) => m.type === 'night2');
    expect(view?.type === 'night2' && view.view.me?.picks.map((f) => f.id)).toEqual([DEMO_FILMS[1]!.id]);
    // A browser without the cookie can't take a seat.
    const c = connect(url);
    expect(await c.call({ type: 'guest.join', name: 'Eve' })).toMatchObject({ ok: false, code: 'cookies' });
  });

  it('tells a guest the host took them out; the seat can’t come back', async () => {
    await start();
    const { url } = svc.createGuestLink('night-1');
    const cookie = await seatCookie(url);
    const a = connect(url, { cookie });
    await until(() => a.msgs.find((m) => m.type === 'guest.hello'));
    expect(await a.call({ type: 'guest.join', name: 'Dot' })).toMatchObject({ ok: true });
    await until(() => a.msgs.find((m) => m.type === 'night2'));
    bridge.takeOut('Dot');
    await until(() => a.msgs.find((m) => m.type === 'guest.out'));
    await until(() => bridge.subscribers() === 0);
    // A reload doesn't seat it again, and a new name from the same browser is refused.
    const b = connect(url, { cookie });
    await until(() => b.msgs.find((m) => m.type === 'guest.hello'));
    expect(b.msgs[0]).toEqual({ type: 'guest.hello', name: null });
    expect(await b.call({ type: 'guest.join', name: 'Dot again' })).toMatchObject({ ok: false, code: 'gone' });
    expect(bridge.players).toHaveLength(0);
  });

  it('refuses cross-site websockets and unknown tokens', async () => {
    await start();
    const { url } = svc.createGuestLink('night-1');
    expect(await connect(url, { origin: 'https://evil.example.org' }).opened).toBe(403);
    expect(await connect(`${BASE}/j/${newToken()}`).opened).toBe(404);
  });

  it('respects max players and rate-limits joins per address and per link', async () => {
    await start({ limits: { joinsPerIp: 2 } });
    const { url } = svc.createGuestLink('night-1');
    const join = async (name: string, headers: Record<string, string> = {}) => {
      const g = connect(url, { cookie: await seatCookie(url), headers });
      return (await g.call({ type: 'guest.join', name })) as { ok: boolean; code?: string };
    };
    bridge.maxPlayers = 1;
    expect(await join('One')).toMatchObject({ ok: true });
    expect(await join('Two')).toMatchObject({ ok: false, code: 'full' });
    expect(await join('Three')).toMatchObject({ ok: false, code: 'rate_limited' });
    await svc.close();

    // Behind the trusted proxy, each guest's own address counts; untrusted peers can't fake one.
    bridge = new FakeBridge();
    await start({ trustedProxy: '127.0.0.1', limits: { joinsPerIp: 1, joinsPerLink: 3 } });
    const link2 = svc.createGuestLink('night-1').url;
    const joinVia = async (name: string, xff: string) => {
      const g = connect(link2, { cookie: await seatCookie(link2), headers: { 'x-forwarded-for': xff } });
      return (await g.call({ type: 'guest.join', name })) as { ok: boolean; code?: string };
    };
    expect(await joinVia('A', '203.0.113.1')).toMatchObject({ ok: true });
    expect(await joinVia('B', '203.0.113.1')).toMatchObject({ ok: false, code: 'rate_limited' });
    expect(await joinVia('C', '203.0.113.2')).toMatchObject({ ok: true });
    expect(await joinVia('D', '203.0.113.3')).toMatchObject({ ok: true });
    expect(await joinVia('E', '203.0.113.4')).toMatchObject({ ok: false, code: 'rate_limited' });
  });

  it('ends links on revoke, night end and expiry', async () => {
    let t = Date.now();
    await start({ now: () => t, sweepMs: 60_000 });
    const one = svc.createGuestLink('night-1').url;
    const g = connect(one, { cookie: await seatCookie(one) });
    await g.call({ type: 'guest.join', name: 'Fay' });
    svc.revokeGuestLinks('night-1');
    await until(() => g.msgs.find((m) => m.type === 'guest.ended'));
    expect((await fetch(local(one))).status).toBe(404);

    const two = svc.createGuestLink('night-1').url;
    expect((await fetch(local(two))).status).toBe(200);
    t += LINK_TTL_MS;
    expect((await fetch(local(two))).status).toBe(404);

    t = Date.now();
    const three = svc.createGuestLink('night-1').url;
    nightLive = false;
    expect((await fetch(local(three))).status).toBe(410);
  });

  it('never logs a link token or a seat cookie', async () => {
    await start();
    const { url } = svc.createGuestLink('night-1');
    const cookie = await seatCookie(url);
    const g = connect(url, { cookie });
    await g.call({ type: 'guest.join', name: 'Gil' });
    await get(`/j/${tokenOf(url)}/art/${OFF_THEME_ID}`);
    svc.revokeGuestLinks('night-1');
    await until(() => g.msgs.find((m) => m.type === 'guest.ended'));
    expect(logged.length).toBeGreaterThan(0);
    const all = logged.join('\n');
    expect(all).not.toContain(tokenOf(url));
    expect(all).not.toContain(cookie.split('=')[1]!);
  });
});
