// Accounts end to end against the fakes: link via the TV (Quick Connect + jamfin.link_account), with a code, with a
// password; every TV result; Quick Connect off; cancel; unlink revoking the token; admin gating; the guest account;
// /api/accounts; and no token, password or Quick Connect secret in any reply, push or log line.
import { stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_PROFILES } from '../../test/fake-ha/src/fixture.js';
import { ingressRequest, ingressSocket, type IngressSocket, type IngressUser } from '../../test/fake-ha/src/ingress.js';
import type { LinkResult } from '../../test/fake-ha/src/server.js';
import { authHeader } from '../src/jellyfin.js';
import { GUEST_KEY } from '../src/store.js';
import { ADA, BRAM, CLEO, link, startStack, until, type Stack } from './helpers.js';

type M = Record<string, unknown>;
const ADA_PROFILE = DEMO_PROFILES[0]!.id;
const BRAM_PROFILE = DEMO_PROFILES[1]!.id;
/** Demo passwords are "demo-<name>" (built, so no credential literal sits in the source). */
const pw = (name: string) => ['demo', name.toLowerCase()].join('-');

// Everything the add-on logs, at debug level, for the leak check at the end.
const logged: string[] = [];
const passwordsUsed = new Set<string>();
const allMessages: M[] = [];
const allTokens = new Set<string>();
const allSecrets = new Set<string>();

describe('accounts', () => {
  let s: Stack;
  const open: IngressSocket[] = [];
  let seq = 0;
  const prevLevel = process.env.JAMFIN_LOG_LEVEL;

  beforeAll(() => {
    process.env.JAMFIN_LOG_LEVEL = 'debug';
    for (const fn of ['log', 'error', 'warn'] as const) {
      vi.spyOn(console, fn).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')));
    }
  });
  afterAll(() => {
    vi.restoreAllMocks();
    process.env.JAMFIN_LOG_LEVEL = prevLevel;
  });

  const start = async (opts: { guestUser?: string; timings?: Record<string, number> } = {}) => {
    s = await startStack({
      ha: { linkDelayMs: 30 },
      app: { accountTimings: { pollMs: 20, codePollMs: 20, ...opts.timings }, ...(opts.guestUser ? { guestUser: opts.guestUser } : {}) },
    });
  };
  afterEach(async () => {
    for (const c of open.splice(0)) {
      allMessages.push(...c.messages);
      c.close();
    }
    if (s) {
      for (const t of s.jf.issuedTokens()) allTokens.add(t);
      for (const r of s.jf.requests) if (r.query.secret) allSecrets.add(r.query.secret);
      await s.close();
    }
  });

  const connect = async (user: IngressUser) => {
    const c = ingressSocket(s.wsUrl, { user });
    open.push(c);
    await c.next((m) => m.type === 'hello');
    return c;
  };
  /** Send a command; resolves with its result. */
  const call = async (c: IngressSocket, msg: M, timeoutMs = 3000) => {
    const id = ++seq;
    c.send({ ...msg, id });
    return c.next((m) => m.type === 'result' && m.id === id, timeoutMs);
  };
  const progress = (c: IngressSocket, state: string) => c.next((m) => m.type === 'account.progress' && m.state === state);

  describe('link via the TV', () => {
    it('approved: prompts the TV, authorizes, stores the link (0600) and refreshes the hello', async () => {
      await start();
      const c = await connect(CLEO);
      const r = await call(c, { type: 'account.linkViaTv', profileId: BRAM_PROFILE });
      expect(r).toMatchObject({
        ok: true,
        data: { status: { linked: true, jellyfinName: 'Bram', jellyfinUserId: BRAM_PROFILE, serverName: 'Demo Library', method: 'tv', asGuest: false } },
      });
      // The TV was asked with the Quick Connect code, the profile and the requester's HA display name.
      const call0 = s.ha.calls.find((x) => x.service === 'link_account')!;
      expect(call0).toMatchObject({ domain: 'jamfin', return_response: true, service_data: { profile: BRAM_PROFILE, requester: 'Cleo' } });
      expect(call0.service_data.code).toMatch(/^\d{6}$/);
      // Progress: waiting_tv with the TV's 60 s deadline, then authorizing, then linked.
      const waiting = await progress(c, 'waiting_tv');
      const left = Date.parse(String(waiting.deadline)) - Date.now();
      expect(left).toBeGreaterThan(55_000);
      expect(left).toBeLessThanOrEqual(60_000);
      await progress(c, 'authorizing');
      expect(await progress(c, 'linked')).toMatchObject({ flow: 'tv', guest: false, status: { linked: true, jellyfinName: 'Bram' } });
      const states = c.messages.filter((m) => m.type === 'account.progress').map((m) => m.state);
      expect(states).toEqual(['waiting_tv', 'authorizing', 'linked']);
      // Fresh hello with the link.
      await c.next((m) => m.type === 'hello' && (m.user as M).linked === true);
      // Stored server-side only, 0600.
      const acc = s.app.store.account(CLEO.id)!;
      expect(acc).toMatchObject({ jellyfinUserId: BRAM_PROFILE, jellyfinName: 'Bram', method: 'tv', serverName: 'Demo Library' });
      expect(s.jf.tokenValid(acc.token)).toBe(true);
      const file = path.join(s.dataDir, 'accounts.json');
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(JSON.parse(await readFile(file, 'utf8'))[CLEO.id].token).toBe(acc.token);
      // account.status agrees.
      expect(await call(c, { type: 'account.status' })).toMatchObject({ ok: true, data: { linked: true, jellyfinName: 'Bram', serverName: 'Demo Library', method: 'tv' } });
    });

    for (const result of ['declined', 'timeout', 'busy', 'rate_limited', 'error'] as LinkResult[]) {
      it(`${result}: a friendly error, nothing stored`, async () => {
        await start();
        s.ha.linkResult = result;
        const c = await connect(CLEO);
        const r = await call(c, { type: 'account.linkViaTv', profileId: BRAM_PROFILE });
        expect(r).toMatchObject({ ok: false, code: result });
        expect(String(r.error).length).toBeGreaterThan(10);
        expect(await progress(c, 'failed')).toMatchObject({ flow: 'tv', code: result });
        expect(s.app.store.account(CLEO.id)).toBeUndefined();
      });
    }

    it('no answer from the TV: the add-on’s own deadline → timeout', async () => {
      await start({ timings: { tvGraceMs: -59_850 } }); // 60 s prompt − this = 150 ms
      s.ha.linkResult = 'none';
      const c = await connect(CLEO);
      expect(await call(c, { type: 'account.linkViaTv', profileId: BRAM_PROFILE })).toMatchObject({ ok: false, code: 'timeout' });
    });

    it('cancel stops the flow; the TV result that comes later is ignored', async () => {
      await start();
      s.ha.linkResult = 'none';
      const c = await connect(CLEO);
      const id = ++seq;
      c.send({ type: 'account.linkViaTv', id, profileId: BRAM_PROFILE });
      await progress(c, 'waiting_tv');
      expect(await call(c, { type: 'account.cancel' })).toMatchObject({ ok: true, data: { cancelled: true } });
      expect(await c.next((m) => m.type === 'result' && m.id === id)).toMatchObject({ ok: false, code: 'cancelled' });
      const req = s.ha.linkRequests[0]!;
      s.jf.authorizeQuickConnect(req.code, BRAM_PROFILE);
      s.ha.fireEvent('jamfin_event', { device_id: s.ha.home.tvs[0]!.deviceId, event: 'link_account', result: 'approved', profile: BRAM_PROFILE, requester: 'Cleo' });
      await new Promise((r) => setTimeout(r, 150));
      expect(s.app.store.account(CLEO.id)).toBeUndefined();
      expect(await call(c, { type: 'account.cancel' })).toMatchObject({ ok: true, data: { cancelled: false } });
    });

    it('ignores result events for another profile or requester', async () => {
      await start();
      s.ha.linkResult = 'none';
      const c = await connect(CLEO);
      const id = ++seq;
      c.send({ type: 'account.linkViaTv', id, profileId: BRAM_PROFILE });
      await progress(c, 'waiting_tv');
      const tv = s.ha.home.tvs[0]!.deviceId;
      s.ha.fireEvent('jamfin_event', { device_id: tv, event: 'link_account', result: 'declined', profile: ADA_PROFILE, requester: 'Cleo' });
      s.ha.fireEvent('jamfin_event', { device_id: tv, event: 'link_account', result: 'declined', profile: BRAM_PROFILE, requester: 'Ada' });
      await new Promise((r) => setTimeout(r, 100));
      expect(c.messages.some((m) => m.type === 'result' && m.id === id)).toBe(false);
      s.ha.fireEvent('jamfin_event', { device_id: tv, event: 'link_account', result: 'rate_limited', profile: BRAM_PROFILE, requester: 'Cleo' });
      expect(await c.next((m) => m.type === 'result' && m.id === id)).toMatchObject({ ok: false, code: 'rate_limited' });
    });

    it('Quick Connect off → quick_connect_disabled (the UI offers the password route)', async () => {
      await start();
      s.jf.quickConnectEnabled = false;
      const c = await connect(CLEO);
      expect(await call(c, { type: 'account.linkViaTv', profileId: BRAM_PROFILE })).toMatchObject({ ok: false, code: 'quick_connect_disabled' });
      expect(await call(c, { type: 'account.linkViaCode' })).toMatchObject({ ok: false, code: 'quick_connect_disabled' });
      expect(s.ha.linkRequests).toHaveLength(0);
    });

    it('validation: bad or unknown profile', async () => {
      await start();
      const c = await connect(CLEO);
      expect(await call(c, { type: 'account.linkViaTv' })).toMatchObject({ ok: false, code: 'bad_request' });
      expect(await call(c, { type: 'account.linkViaTv', profileId: 'f'.repeat(32) })).toMatchObject({ ok: false, code: 'unknown_profile' });
    });
  });

  describe('link with a code', () => {
    it('returns the code at once; a signed-in Jellyfin app authorizes it → linked', async () => {
      await start();
      const c = await connect(BRAM);
      const r = await call(c, { type: 'account.linkViaCode' });
      const data = r.data as { quickConnectCode: string; deadline: string };
      expect(r.ok).toBe(true);
      expect(data.quickConnectCode).toMatch(/^\d{6}$/);
      expect(Date.parse(data.deadline) - Date.now()).toBeGreaterThan(4 * 60_000);
      expect(await progress(c, 'waiting_code')).toMatchObject({ quickConnectCode: data.quickConnectCode });
      // Bram, signed in to some Jellyfin app, enters the code there.
      const appToken = s.jf.login('Bram');
      const res = await fetch(`${s.jf.url}/QuickConnect/Authorize?code=${data.quickConnectCode}`, {
        method: 'POST',
        headers: { Authorization: authHeader({ haUserId: 'some-phone', deviceName: 'Phone', token: appToken }) },
      });
      expect(await res.json()).toBe(true);
      expect(await progress(c, 'linked')).toMatchObject({ flow: 'code', status: { linked: true, jellyfinName: 'Bram', method: 'code' } });
      expect(s.app.store.account(BRAM.id)).toMatchObject({ jellyfinName: 'Bram', method: 'code' });
    });

    it('expires after the time limit', async () => {
      await start({ timings: { codeMs: 200 } });
      const c = await connect(BRAM);
      expect(await call(c, { type: 'account.linkViaCode' })).toMatchObject({ ok: true });
      expect(await progress(c, 'failed')).toMatchObject({ flow: 'code', code: 'expired' });
      expect(s.app.store.account(BRAM.id)).toBeUndefined();
    });

    it('a code Jellyfin forgot → expired; cancel → cancelled', async () => {
      await start();
      const c = await connect(BRAM);
      await call(c, { type: 'account.linkViaCode' });
      s.jf.expireQuickConnect();
      expect(await progress(c, 'failed')).toMatchObject({ code: 'expired' });
      const c2 = await connect(CLEO);
      await call(c2, { type: 'account.linkViaCode' });
      expect(await call(c2, { type: 'account.cancel' })).toMatchObject({ data: { cancelled: true } });
      expect(await progress(c2, 'failed')).toMatchObject({ code: 'cancelled' });
    });
  });

  describe('link with a password', () => {
    it('right password → linked; the password is never stored', async () => {
      await start();
      const c = await connect(BRAM);
      passwordsUsed.add(pw('Bram'));
      const r = await call(c, { type: 'account.linkViaPassword', username: 'bram', password: pw('Bram') });
      expect(r).toMatchObject({ ok: true, data: { status: { linked: true, jellyfinName: 'Bram', method: 'password' } } });
      const file = await readFile(path.join(s.dataDir, 'accounts.json'), 'utf8');
      expect(file).not.toContain(pw('Bram'));
    });

    it('wrong password → invalid_credentials', async () => {
      await start();
      const c = await connect(BRAM);
      const wrong = `${pw('Bram')}-nope`;
      passwordsUsed.add(wrong);
      const r = await call(c, { type: 'account.linkViaPassword', username: 'Bram', password: wrong });
      expect(r).toMatchObject({ ok: false, code: 'invalid_credentials', error: 'Wrong username or password.' });
      expect(await progress(c, 'failed')).toMatchObject({ flow: 'password', code: 'invalid_credentials' });
      expect(await call(c, { type: 'account.linkViaPassword', password: wrong })).toMatchObject({ ok: false, code: 'bad_request' });
      expect(s.app.store.account(BRAM.id)).toBeUndefined();
    });

    it('relinking replaces and revokes the old token', async () => {
      await start();
      const old = await link(s, BRAM.id, 'Ada');
      const c = await connect(BRAM);
      passwordsUsed.add(pw('Bram'));
      expect(await call(c, { type: 'account.linkViaPassword', username: 'Bram', password: pw('Bram') })).toMatchObject({ ok: true });
      await until(() => !s.jf.tokenValid(old));
      expect(s.app.store.account(BRAM.id)!.jellyfinName).toBe('Bram');
    });
  });

  describe('unlink and admin', () => {
    it('unlink revokes the token in Jellyfin and refreshes the hello', async () => {
      await start();
      const token = await link(s, BRAM.id, 'Bram');
      const c = await connect(BRAM);
      expect(await call(c, { type: 'account.unlink' })).toMatchObject({ ok: true, data: { revoked: true } });
      expect(s.jf.tokenValid(token)).toBe(false);
      expect(s.app.store.account(BRAM.id)).toBeUndefined();
      await c.next((m) => m.type === 'hello' && (m.user as M).linked === false);
      expect(await call(c, { type: 'account.unlink' })).toMatchObject({ ok: false, code: 'not_linked' });
    });

    it('non-admins can’t list, unlink others or set up the guest', async () => {
      await start({ guestUser: 'Guest' });
      const ada = await link(s, ADA.id, 'Ada');
      const c = await connect(BRAM);
      expect(await call(c, { type: 'account.list' })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await call(c, { type: 'account.unlinkOther', haUserId: ADA.id })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await call(c, { type: 'account.linkViaPassword', guest: true, username: 'Guest', password: '' })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await call(c, { type: 'account.status', guest: true })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(s.jf.tokenValid(ada)).toBe(true);
      expect((await ingressRequest(s.url('/api/accounts'), { user: BRAM })).status).toBe(403);
      expect((await ingressRequest(s.url(`/api/accounts/${ADA.id}`), { user: BRAM, method: 'DELETE' })).status).toBe(403);
    });

    it('admins: list every non-system HA user with link status (no tokens), unlink others', async () => {
      await start();
      const bram = await link(s, BRAM.id, 'Bram');
      const c = await connect(ADA);
      const r = await call(c, { type: 'account.list' });
      const data = r.data as { users: M[]; guest: M };
      expect(data.users.map((u) => u.name)).toEqual(['Ada', 'Bram', 'Cleo']);
      expect(data.users.find((u) => u.id === BRAM.id)).toMatchObject({ linked: true, jellyfinName: 'Bram', isAdmin: false });
      expect(data.users.find((u) => u.id === ADA.id)).toMatchObject({ linked: false, isAdmin: true });
      expect(data.guest).toEqual({ configured: null, linked: false, jellyfinName: null });
      expect(JSON.stringify(r)).not.toContain(bram);
      expect(JSON.stringify(r)).not.toMatch(/token/i);
      expect(await call(c, { type: 'account.unlinkOther', haUserId: BRAM.id })).toMatchObject({ ok: true, data: { revoked: true } });
      expect(s.jf.tokenValid(bram)).toBe(false);
      expect(await call(c, { type: 'account.unlinkOther', haUserId: '../x' })).toMatchObject({ ok: false, code: 'bad_request' });
    });

    it('/api/accounts: status, admin list, unlink', async () => {
      await start();
      const bram = await link(s, BRAM.id, 'Bram');
      const me = await ingressRequest(s.url('/api/accounts/me'), { user: BRAM });
      expect(me.json()).toEqual({ linked: true, jellyfinName: 'Bram', jellyfinUserId: s.jf.userByName('Bram')!.Id, serverName: null, method: null, asGuest: false });
      const list = await ingressRequest(s.url('/api/accounts'), { user: ADA });
      expect(list.status).toBe(200);
      expect(list.text()).not.toContain(bram);
      const del = await ingressRequest(s.url(`/api/accounts/${BRAM.id}`), { user: ADA, method: 'DELETE' });
      expect(del.json()).toEqual({ revoked: true });
      expect(s.jf.tokenValid(bram)).toBe(false);
      expect((await ingressRequest(s.url('/api/accounts/me'), { user: BRAM, method: 'DELETE' })).status).toBe(404);
      expect((await ingressRequest(s.url('/api/accounts/me'), { user: null })).status).toBe(401);
    });
  });

  describe('guest', () => {
    it('an admin links the guest once; unlinked users then browse as the guest', async () => {
      await start({ guestUser: 'Guest' });
      const c = await connect(ADA);
      const r = await call(c, { type: 'account.linkViaPassword', guest: true, username: 'Guest', password: '' });
      expect(r).toMatchObject({ ok: true, data: { guest: { configured: 'Guest', linked: true, jellyfinName: 'Guest' } } });
      expect(s.app.store.account(ADA.id)).toBeUndefined(); // Ada's own link is untouched
      const guestId = s.jf.userByName('Guest')!.Id;
      expect(s.app.accounts.status(CLEO.id)).toEqual({ linked: false, jellyfinName: null, jellyfinUserId: null, serverName: null, method: null, asGuest: true });
      expect(s.app.store.token(CLEO.id)?.guest).toBe(true);
      expect(s.app.accounts.profileFor(CLEO.id)).toEqual({ jellyfinUserId: guestId, guest: true });
      const cleo = await connect(CLEO);
      expect(await call(cleo, { type: 'account.status' })).toMatchObject({ data: { linked: false, asGuest: true } });
      // Unlink the guest (admin): token revoked, guest view gone.
      const token = s.app.store.account(GUEST_KEY)!.token;
      expect(await call(c, { type: 'account.unlink', guest: true })).toMatchObject({ ok: true, data: { revoked: true } });
      expect(s.jf.tokenValid(token)).toBe(false);
      expect(s.app.accounts.status(CLEO.id).asGuest).toBe(false);
    });

    it('the guest via the TV uses the guest’s profile', async () => {
      await start({ guestUser: 'Guest' });
      const c = await connect(ADA);
      const guestId = s.jf.userByName('Guest')!.Id;
      // The demo TV only knows Ada and Bram: add the guest profile to it.
      const mp = s.ha.home.tvs[0]!.mediaPlayer;
      s.ha.patchAttributes(mp, { profiles: [...DEMO_PROFILES, { id: guestId, name: 'Guest', picture: null }] });
      await c.next((m) => m.type === 'tv' && ((m.state as { profiles: M[] }).profiles ?? []).some((p) => p.id === guestId));
      const r = await call(c, { type: 'account.linkViaTv', guest: true, profileId: guestId });
      expect(r).toMatchObject({ ok: true, data: { guest: { configured: 'Guest', linked: true, jellyfinName: 'Guest' } } });
      expect(s.ha.linkRequests[0]).toMatchObject({ profile: guestId, requester: 'Ada' });
      expect(s.app.store.account(GUEST_KEY)).toMatchObject({ jellyfinUserId: guestId, method: 'tv' });
      expect(s.app.store.account(ADA.id)).toBeUndefined();
    });

    it('guest_mismatch: linking someone else as the guest is refused and their token revoked', async () => {
      await start({ guestUser: 'Guest' });
      const c = await connect(ADA);
      passwordsUsed.add(pw('Bram'));
      expect(await call(c, { type: 'account.linkViaPassword', guest: true, username: 'Bram', password: pw('Bram') })).toMatchObject({
        ok: false,
        code: 'guest_mismatch',
      });
      expect(s.app.store.account(GUEST_KEY)).toBeUndefined();
      const bramTokens = s.jf.issuedTokens();
      await until(() => bramTokens.every((t) => !s.jf.tokenValid(t)));
    });

    it('no guest_user option: guest setup is off', async () => {
      await start();
      const c = await connect(ADA);
      expect(await call(c, { type: 'account.linkViaCode', guest: true })).toMatchObject({ ok: false, code: 'guest_disabled' });
      expect(s.app.accounts.status(CLEO.id).asGuest).toBe(false);
    });
  });

  it('never leaks tokens, passwords or Quick Connect secrets into replies, pushes or logs', () => {
    expect(allTokens.size).toBeGreaterThan(5);
    expect(allSecrets.size).toBeGreaterThan(3);
    expect(passwordsUsed.size).toBeGreaterThan(1);
    expect(logged.length).toBeGreaterThan(10); // debug logging was on
    const wire = JSON.stringify(allMessages);
    const logs = logged.join('\n');
    for (const secret of [...allTokens, ...allSecrets, ...passwordsUsed]) {
      expect(wire).not.toContain(secret);
      expect(logs).not.toContain(secret);
    }
  });
});
