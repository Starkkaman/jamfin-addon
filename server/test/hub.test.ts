import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_JOIN_URL } from '../../test/fake-ha/src/fixture.js';
import { ingressRequest, ingressSocket, type IngressSocket } from '../../test/fake-ha/src/ingress.js';
import { VERSION } from '../src/version.js';
import { ADA, BRAM, CLEO, link, startStack, until, type Stack } from './helpers.js';

type M = Record<string, unknown>;

describe('hub', () => {
  let s: Stack;
  const open: IngressSocket[] = [];
  const connect = async (user = ADA) => {
    const c = ingressSocket(s.wsUrl, { user });
    open.push(c);
    await c.next((m) => m.type === 'hello');
    await c.next((m) => m.type === 'tv');
    return c;
  };
  beforeAll(async () => {
    s = await startStack();
  });
  afterEach(() => {
    for (const c of open.splice(0)) c.close();
  });
  afterAll(() => s.close());

  it('hello: version, user (admin, unlinked), TVs, features', async () => {
    const c = await connect(ADA);
    const hello = c.messages.find((m) => m.type === 'hello')!;
    expect(hello).toEqual({
      type: 'hello',
      version: VERSION,
      user: { id: ADA.id, name: 'Ada', isAdmin: true, linked: false, jellyfinName: null },
      tvs: [{ id: s.ha.home.tvs[0]!.deviceId, name: 'Demo TV', available: true }],
      tvId: s.ha.home.tvs[0]!.deviceId,
      features: { v14: true, bias: false },
    });
    const tv = c.messages.find((m) => m.type === 'tv') as { state: { media: { title: string } } };
    expect(tv.state.media.title).toBe('The Lantern Keeper');
  });

  it('hello: a linked admin and an unlinked non-admin', async () => {
    await link(s, ADA.id, 'Ada');
    const a = await connect(ADA);
    expect(a.messages[0]!.user).toMatchObject({ isAdmin: true, linked: true, jellyfinName: 'Ada' });
    const b = await connect(BRAM);
    expect(b.messages[0]!.user).toMatchObject({ name: 'Bram', isAdmin: false, linked: false, jellyfinName: null });
  });

  it('pushes TV state when HA entities change, without duplicates', async () => {
    const c = await connect();
    const before = c.messages.filter((m) => m.type === 'tv').length;
    s.ha.patchAttributes('media_player.demo_tv', { media_position: 3000 });
    const m = await c.next((x) => x.type === 'tv' && (x.state as { media: { position: number } }).media.position === 3000);
    expect(m).toBeTruthy();
    s.ha.setState('light.demo_lamp', 'off'); // not Jamfin: nothing sent
    s.ha.patchAttributes('media_player.demo_tv', { media_position: 3000 }); // same normalised state
    await new Promise((r) => setTimeout(r, 100));
    expect(c.messages.filter((x) => x.type === 'tv').length).toBe(before + 1);
  });

  it('tv.command passthrough: pause, play, seek; validation; stubs', async () => {
    const c = await connect();
    c.send({ type: 'tv.command', id: 1, command: 'pause' });
    expect(await c.next((m) => m.type === 'result' && m.id === 1)).toMatchObject({ ok: true });
    expect(s.ha.calls.at(-1)).toMatchObject({ domain: 'media_player', service: 'media_pause', target: { entity_id: 'media_player.demo_tv' } });
    await c.next((m) => m.type === 'tv' && (m.state as { playerState: string }).playerState === 'paused');
    c.send({ type: 'tv.command', id: 2, command: 'seek', position: 1234 });
    await c.next((m) => m.type === 'result' && m.id === 2);
    expect(s.ha.calls.at(-1)).toMatchObject({ service: 'media_seek', service_data: { seek_position: 1234 } });
    c.send({ type: 'tv.command', id: 3, command: 'seek', position: -1 });
    expect(await c.next((m) => m.type === 'result' && m.id === 3)).toMatchObject({ ok: false, code: 'bad_request' });
    c.send({ type: 'tv.command', id: 4, command: 'explode' });
    expect(await c.next((m) => m.type === 'result' && m.id === 4)).toMatchObject({ ok: false, code: 'bad_request' });
    c.send({ type: 'tv.play', id: 5, item: 'x' });
    expect(await c.next((m) => m.type === 'result' && m.id === 5)).toMatchObject({ ok: false, code: 'not_implemented' });
    c.send({ type: 'tv.command', id: 6, command: 'play' });
    await c.next((m) => m.type === 'result' && m.id === 6);
    expect(s.ha.calls.at(-1)).toMatchObject({ service: 'media_play' });
  });

  it('HA errors come back as results', async () => {
    const c = await connect();
    s.ha.failService = () => ({ code: 'home_assistant_error', message: 'TV offline', translation_key: 'offline' });
    try {
      c.send({ type: 'tv.command', id: 7, command: 'play' });
      expect(await c.next((m) => m.type === 'result' && m.id === 7)).toMatchObject({ ok: false, code: 'offline', error: 'TV offline' });
    } finally {
      s.ha.failService = null;
    }
  });

  it('messages sent right after open are handled after the hello', async () => {
    const c = ingressSocket(s.wsUrl, { user: BRAM });
    open.push(c);
    await c.opened;
    c.send({ type: 'tv.command', id: 'early', command: 'play' });
    const r = await c.next((m) => m.type === 'result' && m.id === 'early');
    expect(r).toMatchObject({ ok: true });
    expect(c.messages.findIndex((m) => m.type === 'hello')).toBeLessThan(c.messages.indexOf(r));
  });

  it('join_url is never broadcast; only the asking browser gets it', async () => {
    const asker = await connect(BRAM);
    const other = await connect(CLEO);
    const night = 'sensor.demo_tv_movie_night';
    s.ha.setState(night, 'lobby', { ...s.ha.getState(night)!.attributes, join_url: DEMO_JOIN_URL, host: 'Ada' });
    await asker.next((m) => m.type === 'tv' && (m.state as { movieNight: { phase: string } }).movieNight.phase === 'lobby');
    await other.next((m) => m.type === 'tv' && (m.state as { movieNight: { joinable: boolean } }).movieNight.joinable);
    asker.send({ type: 'movienight.joinUrl', id: 9 });
    const reply = await asker.next((m) => m.type === 'joinUrl');
    expect(reply).toEqual({ type: 'joinUrl', id: 9, tvId: s.ha.home.tvs[0]!.deviceId, url: DEMO_JOIN_URL });
    await new Promise((r) => setTimeout(r, 100));
    const leaks = (c: IngressSocket) => c.messages.filter((m) => m.type !== 'joinUrl' && JSON.stringify(m).includes('DEMO42'));
    expect(leaks(asker)).toEqual([]);
    expect(leaks(other)).toEqual([]);
    expect(other.messages.some((m) => m.type === 'joinUrl')).toBe(false);
    s.ha.setState(night, 'idle', { ...s.ha.getState(night)!.attributes, join_url: null });
  });

  it('no Jellyfin token in any API or websocket payload', async () => {
    const token = await link(s, ADA.id, 'Ada');
    const c = await connect(ADA);
    c.send({ type: 'tv.command', id: 1, command: 'play' });
    c.send({ type: 'movienight.joinUrl', id: 2 });
    await c.next((m) => m.type === 'joinUrl');
    s.ha.patchAttributes('media_player.demo_tv', { media_position: 42 });
    await c.next((m) => m.type === 'tv' && (m.state as { media: { position: number } }).media.position === 42);
    const me = await ingressRequest(s.url('/api/me'), { user: ADA });
    const health = await ingressRequest(s.url('/api/health'), { user: ADA });
    const lib = await ingressRequest(s.url('/api/library/items'), { user: ADA });
    for (const text of [...c.messages.map((m: M) => JSON.stringify(m)), me.text(), health.text(), lib.text(), JSON.stringify(me.headers)]) {
      expect(text).not.toContain(token);
    }
    expect(me.json()).toMatchObject({ account: { linked: true, jellyfinName: 'Ada' } });
    // The token is on disk, for the server only.
    expect(await readFile(path.join(s.dataDir, 'accounts.json'), 'utf8')).toContain(token);
  });
});

describe('hub with two TVs', () => {
  let s: Stack;
  const open: IngressSocket[] = [];
  const connect = async (user = ADA) => {
    const c = ingressSocket(s.wsUrl, { user });
    open.push(c);
    await c.next((m) => m.type === 'tv');
    return c;
  };
  beforeAll(async () => {
    s = await startStack({ tvs: 2 });
  });
  afterEach(() => {
    for (const c of open.splice(0)) c.close();
  });
  afterAll(() => s.close());

  it('lists both, picks the first by default, keeps the choice per user', async () => {
    const [tvA, tvB] = s.ha.home.tvs; // Demo TV, Demo Projector
    const a1 = await connect(ADA);
    const a2 = await connect(ADA);
    const b = await connect(BRAM);
    const hello = a1.messages[0]!;
    expect((hello.tvs as { name: string }[]).map((t) => t.name)).toEqual(['Demo Projector', 'Demo TV']);
    expect(hello.tvId).toBe(tvB!.deviceId);
    a1.send({ type: 'tv.select', id: 1, tvId: tvA!.deviceId });
    // Every browser of the same user follows (the broadcast goes out before the disk write).
    await a2.next((m) => m.type === 'tvs' && m.tvId === tvA!.deviceId);
    await a2.next((m) => m.type === 'tv' && m.tvId === tvA!.deviceId);
    expect(await a1.next((m) => m.type === 'result' && m.id === 1)).toMatchObject({ ok: true });
    const settings = JSON.parse(await readFile(path.join(s.dataDir, 'settings.json'), 'utf8')) as { tvChoice: Record<string, string> };
    expect(settings.tvChoice[ADA.id]).toBe(tvA!.deviceId);
    await new Promise((r) => setTimeout(r, 50));
    expect(b.messages.some((m) => m.type === 'tvs')).toBe(false);
    const again = await connect(ADA);
    expect(again.messages[0]!.tvId).toBe(tvA!.deviceId);
    a1.send({ type: 'tv.select', id: 2, tvId: 'nope' });
    expect(await a1.next((m) => m.type === 'result' && m.id === 2)).toMatchObject({ ok: false, code: 'unknown_tv' });
  });

  it('a newly registered TV reaches open browsers', async () => {
    const c = await connect(CLEO);
    s.ha.addEntity({ entity_id: 'media_player.demo_extra', platform: 'jamfin', device_id: 'extra-device', config_entry_id: 'X', disabled_by: null, hidden_by: null, unique_id: 'extra' });
    const m = await c.next((x) => x.type === 'tvs' && (x.tvs as unknown[]).length === 3, 3000);
    expect(m).toBeTruthy();
    await until(() => s.app.tvs().length === 3);
  });
});
