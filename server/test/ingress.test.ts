import type { IncomingMessage } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requestAllowed, routePath, SUPERVISOR_INGRESS_IP, upgradeRoute } from '../src/ingress.js';
import { identify } from '../src/user.js';
import { ingressRequest, ingressSocket } from '../../test/fake-ha/src/ingress.js';
import { ADA, startStack, type Stack } from './helpers.js';

function req(remote: string, url = '/', headers: Record<string, string> = {}): IncomingMessage {
  return { socket: { remoteAddress: remote }, url, headers } as unknown as IncomingMessage;
}
const H = { 'x-remote-user-id': 'abc123', 'x-remote-user-name': 'ada', 'x-remote-user-display-name': 'Ada' };

describe('ingress filter', () => {
  it('allows only the Supervisor proxy in production', () => {
    expect(requestAllowed(req(SUPERVISOR_INGRESS_IP), { dev: false })).toBe(true);
    expect(requestAllowed(req(`::ffff:${SUPERVISOR_INGRESS_IP}`), { dev: false })).toBe(true);
    expect(requestAllowed(req('203.0.113.7'), { dev: false })).toBe(false);
    expect(requestAllowed(req('127.0.0.1', '/'), { dev: false })).toBe(false);
    expect(requestAllowed(req('127.0.0.1', '/api/health'), { dev: false })).toBe(true);
    expect(requestAllowed(req('203.0.113.7'), { dev: true })).toBe(true);
  });

  it('routes websockets only for /api/ws, also under the ingress prefix', () => {
    expect(upgradeRoute(req(SUPERVISOR_INGRESS_IP, '/api/ws'), { dev: false })).toBe('ws');
    expect(upgradeRoute(req(SUPERVISOR_INGRESS_IP, '/api/hassio_ingress/xyz/api/ws'), { dev: false })).toBe('ws');
    expect(upgradeRoute(req(SUPERVISOR_INGRESS_IP, '/other'), { dev: false })).toBeNull();
    expect(upgradeRoute(req('127.0.0.1', '/api/ws'), { dev: false })).toBeNull();
    expect(routePath(req('x', '/api/hassio_ingress/tok/art/a/Primary?w=1'))).toBe('/art/a/Primary');
  });
});

describe('user identity', () => {
  it('trusts the X-Remote-User headers from the proxy', () => {
    expect(identify(req(SUPERVISOR_INGRESS_IP, '/', H), { dev: false })).toEqual({ id: 'abc123', name: 'ada', displayName: 'Ada' });
  });

  it('ignores the headers from anywhere else, even in dev mode', () => {
    expect(identify(req('203.0.113.7', '/', H), { dev: false })).toBeNull();
    expect(identify(req('203.0.113.7', '/', H), { dev: true, devUser: 'devdefault' })).toEqual({ id: 'devdefault', name: '', displayName: '' });
  });

  it('refuses proxy requests without a valid user id', () => {
    expect(identify(req(SUPERVISOR_INGRESS_IP), { dev: false })).toBeNull();
    expect(identify(req(SUPERVISOR_INGRESS_IP, '/', { 'x-remote-user-id': 'bad id!' }), { dev: false })).toBeNull();
  });

  it('dev mode takes ?as= and otherwise the dev default', () => {
    expect(identify(req('127.0.0.1', '/api/ws?as=bram01'), { dev: true })?.id).toBe('bram01');
    expect(identify(req('127.0.0.1', '/api/ws?as=../x'), { dev: true })?.id).toBe('dev');
    expect(identify(req('127.0.0.1', '/api/ws?as=bram01'), { dev: false })).toBeNull();
  });
});

describe('ingress end to end', () => {
  let s: Stack;
  beforeAll(async () => {
    s = await startStack();
  });
  afterAll(() => s.close());

  it('serves the proxy, refuses others (headers or not)', async () => {
    expect((await ingressRequest(s.url('/api/me'), { user: ADA })).status).toBe(200);
    expect((await ingressRequest(s.url('/api/me'), { user: ADA, from: '127.0.0.1' })).status).toBe(403);
    expect((await ingressRequest(s.url('/api/me'), { user: null })).status).toBe(401);
    expect((await ingressRequest(s.url('/api/health'), { from: '127.0.0.1' })).status).toBe(200);
  });

  it('/api/me reflects the header identity', async () => {
    const me = (await ingressRequest(s.url('/api/me'), { user: ADA })).json<{ user: { id: string; name: string; isAdmin: boolean } }>();
    expect(me.user).toEqual({ id: ADA.id, name: 'Ada', isAdmin: true });
  });

  it('refuses websockets from non-proxy addresses', async () => {
    const bad = ingressSocket(s.wsUrl, { user: ADA, from: '127.0.0.1' });
    await expect(bad.opened).rejects.toThrow();
    const good = ingressSocket(s.wsUrl, { user: ADA });
    await good.opened;
    expect((await good.next((m) => m.type === 'hello')).type).toBe('hello');
    good.close();
  });

  it('library endpoints are served behind the guard (unlinked → 403 not_linked; see library.test.ts)', async () => {
    const r = await ingressRequest(s.url('/api/library/views'), { user: ADA });
    expect(r.status).toBe(403);
    expect(r.json()).toEqual({ error: 'not_linked' });
  });
});
