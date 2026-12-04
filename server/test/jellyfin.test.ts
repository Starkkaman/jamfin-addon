import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authHeader, deviceIdFor, JellyfinError, JellyfinSession } from '../src/jellyfin.js';
import { VERSION } from '../src/version.js';
import { startFakeJellyfin, type FakeJellyfin } from '../../test/fake-jellyfin/src/server.js';

describe('Jellyfin client vs the fake', () => {
  let jf: FakeJellyfin;
  beforeAll(async () => {
    jf = await startFakeJellyfin();
  });
  afterAll(() => jf.close());

  const session = (token?: string, deviceName = 'Ada', haUserId = 'ha-ada') =>
    new JellyfinSession({ baseUrl: jf.url + '/' }, { haUserId, deviceName, ...(token ? { token } : {}) });

  it('sends the per-user MediaBrowser header', async () => {
    const token = jf.login('Ada');
    await session(token).me();
    const last = jf.requests.at(-1)!;
    expect(last.auth).toEqual({ Client: 'Jamfin for Home Assistant', Device: 'Ada', DeviceId: deviceIdFor('ha-ada'), Version: VERSION, Token: token });
    expect(last.auth.DeviceId).toMatch(/^jfha-[0-9a-f]{24}$/);
    expect(deviceIdFor('ha-ada')).not.toBe(deviceIdFor('ha-bram'));
    expect(last.userId).toBe(jf.userByName('Ada')!.Id);
  });

  it('encodes awkward device names', async () => {
    expect(authHeader({ haUserId: 'x', deviceName: 'Zoë "Z"' }, '1')).toContain('Device="Zo%C3%AB %22Z%22"');
    await session(jf.login('Bram'), 'Zoë "Z", jr').me();
    expect(jf.requests.at(-1)!.auth.Device).toBe('Zoë "Z", jr');
  });

  it('views, items with filters/sort/paging, search, resume, next up, detail, similar', async () => {
    const s = session(jf.login('Ada'));
    const ada = jf.userByName('Ada')!.Id;
    const views = await s.views(ada);
    expect(views.Items.map((v) => v.CollectionType)).toEqual(['movies', 'tvshows', 'boxsets']);
    const films = views.Items[0]!.Id;
    const page1 = await s.items(ada, { parentId: films, includeItemTypes: ['Movie'], sortBy: ['SortName'], startIndex: 0, limit: 10 });
    expect(page1.TotalRecordCount).toBeGreaterThanOrEqual(40);
    expect(page1.Items).toHaveLength(10);
    const names = page1.Items.map((i) => i.SortName!);
    expect([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))).toEqual(names);
    const newest = await s.items(ada, { parentId: films, sortBy: ['ProductionYear'], sortOrder: 'Descending', limit: 1 });
    expect(newest.Items[0]!.ProductionYear).toBe(2026);
    const unplayed = await s.items(ada, { parentId: films, filters: ['IsUnplayed'] });
    expect(unplayed.TotalRecordCount).toBe(page1.TotalRecordCount - 2);
    const horror = await s.items(ada, { parentId: films, genres: ['Horror'] });
    expect(horror.Items.every((i) => i.Genres!.includes('Horror'))).toBe(true);
    const found = await s.search(ada, 'lantern');
    expect(found.Items.map((i) => i.Name)).toContain('The Lantern Keeper');
    const resume = await s.resume(ada);
    expect(resume.Items.map((i) => i.Name)).toEqual(['Under the Salt Moon', 'The Lantern Keeper']);
    const next = await s.nextUp(ada);
    expect(next.Items[0]!.Name).toBe('Episode 3 of season 1');
    const lantern = found.Items.find((i) => i.Name === 'The Lantern Keeper')!;
    const detail = await s.item(ada, lantern.Id);
    expect(detail.UserData!.PlaybackPositionTicks).toBeGreaterThan(0);
    expect(detail.LocalTrailerCount).toBe(1);
    const similar = await s.similar(ada, lantern.Id);
    expect(similar.Items.length).toBeGreaterThan(0);
    const trailers = await s.localTrailers(ada, lantern.Id);
    expect(trailers).toHaveLength(1);
    const info = await s.playbackInfo(ada, trailers[0]!.Id);
    expect(info.MediaSources[0]!.SupportsDirectStream).toBe(true);
    const withRemote = page1.Items.find((i) => (i.RemoteTrailers ?? []).length > 0)!;
    expect((await s.remoteTrailers(ada, withRemote.Id))[0]!.url).toMatch(/^https:\/\/www\.youtube\.com\//);
  });

  it('Quick Connect: enabled, initiate, connect, authorize (on the TV), authenticate', async () => {
    const anon = session(undefined, 'Cleo', 'ha-cleo');
    expect(await anon.quickConnectEnabled()).toBe(true);
    const qc = await anon.quickConnectInitiate();
    expect(qc.Code).toMatch(/^\d{6}$/);
    expect((await anon.quickConnectState(qc.Secret)).Authenticated).toBe(false);
    await expect(anon.quickConnectAuthenticate(qc.Secret)).rejects.toMatchObject({ kind: 'bad_request' });
    // The TV (signed in as Bram) authorizes the code.
    const tv = session(jf.login('Bram'), 'TV', 'tv');
    expect(await tv.quickConnectAuthorize(qc.Code)).toBe(true);
    expect((await anon.quickConnectState(qc.Secret)).Authenticated).toBe(true);
    const auth = await anon.quickConnectAuthenticate(qc.Secret);
    expect(auth.User.Name).toBe('Bram');
    expect(auth.AccessToken).toMatch(/^[0-9a-f]{32}$/);
    expect(auth.ServerId).toBe(jf.serverId);
    expect((await session(auth.AccessToken).me()).Name).toBe('Bram');
  });

  it('AuthenticateByName and typed errors', async () => {
    const anon = session();
    expect((await anon.authenticateByName('Ada', 'demo-ada')).User.Name).toBe('Ada');
    await expect(anon.authenticateByName('Ada', 'wrong')).rejects.toMatchObject({ kind: 'unauthorized', status: 401 });
    await expect(anon.me()).rejects.toBeInstanceOf(JellyfinError);
    await expect(session(jf.login('Ada')).item('x', '0'.repeat(32))).rejects.toMatchObject({ kind: 'not_found' });
    const dead = new JellyfinSession({ baseUrl: 'http://127.0.0.1:1' }, { haUserId: 'x', deviceName: 'x' });
    await expect(dead.publicInfo()).rejects.toMatchObject({ kind: 'network' });
  });

  it('times out', async () => {
    jf.delayMs = 300;
    try {
      const slow = new JellyfinSession({ baseUrl: jf.url, timeoutMs: 50 }, { haUserId: 'x', deviceName: 'x' });
      await expect(slow.publicInfo()).rejects.toMatchObject({ kind: 'timeout' });
    } finally {
      jf.delayMs = 0;
    }
  });

  it('error messages never contain the token', async () => {
    const token = jf.login('Ada');
    const err = await session(token).item('x', '0'.repeat(32)).catch((e: Error) => e);
    expect(String(err)).not.toContain(token);
  });
});
