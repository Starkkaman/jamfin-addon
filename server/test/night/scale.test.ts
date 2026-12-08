// Movie night at house scale (0.2.1): ~900 films. Past its TTL the film list answers from the cache while one refresh
// runs behind it (a slow Jellyfin never holds up a pick or a film page), the list is fetched as soon as the lobby
// opens / a guest link is made, and tonight's films for the guest poster checks are worked out once per engine change,
// not on every poster request.
import { afterEach, describe, expect, it } from 'vitest';
import type { JellyfinSession, JfItem } from '../../src/jellyfin.js';
import { GuestNight } from '../../src/guest/night-bridge.js';
import { startGuestServer, type GuestService } from '../../src/guest/server.js';
import { NightEngine } from '../../src/night/engine.js';
import { NightRoom } from '../../src/night/room.js';
import { tempDir } from '../helpers.js';

const RATINGS = ['G', 'PG', 'PG-13', 'R'];
const ITEMS = Array.from({ length: 900 }, (_, i) => ({
  Id: `f${i}`,
  Name: `Cobalt Orchard ${i}`,
  ProductionYear: 1960 + (i % 60),
  OfficialRating: RATINGS[i % 4],
  CommunityRating: 6.5,
  RunTimeTicks: 6_000_000_000 * 10,
  Genres: ['Drama', 'Comedy'],
  Tags: ['Blu-ray'],
  Overview: 'An invented film. '.repeat(30),
})) as JfItem[];

/** A Jellyfin whose film list answers only when the test says so. */
function slowJellyfin() {
  const waiting: (() => void)[] = [];
  let calls = 0;
  const session = {
    items: () => {
      calls++;
      return new Promise((resolve) => waiting.push(() => resolve({ Items: ITEMS, TotalRecordCount: ITEMS.length })));
    },
  } as unknown as JellyfinSession;
  return { session, calls: () => calls, answer: () => waiting.splice(0).forEach((f) => f()) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('movie night with ~900 films', () => {
  const closers: (() => unknown)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it('panel: a stale film list answers at once and refreshes once behind it', async () => {
    let t = 0;
    const jf = slowJellyfin();
    const room = new NightRoom({ access: () => ({ session: jf.session, userId: 'u1' }), push: () => undefined, now: () => t, filmsTtlMs: 60_000 });
    closers.push(() => room.close());
    const ada = { id: 'ada', name: 'Ada' };
    expect(await room.command(ada, { type: 'night2.join' })).toMatchObject({ ok: true });
    expect(jf.calls()).toBe(1); // fetched while the host is still in the lobby: the browser opens without waiting
    const first = room.command(ada, { type: 'night2.films', limit: 60 });
    await tick();
    jf.answer();
    expect(await first).toMatchObject({ ok: true, data: { total: 900 } });
    t = 61_000;
    // Jellyfin hasn't answered the refresh: the page and the pick still answer from the cached list.
    expect(await room.command(ada, { type: 'night2.films', limit: 60 })).toMatchObject({ ok: true, data: { total: 900 } });
    expect(await room.command(ada, { type: 'night2.pick', filmId: 'f5' })).toMatchObject({ ok: true });
    expect(jf.calls()).toBe(2);
    jf.answer();
    await tick();
    t = 62_000;
    await room.command(ada, { type: 'night2.films' });
    expect(jf.calls()).toBe(2);
  });

  it('guests: tonight’s films are worked out once per change, and a stale list answers at once', async () => {
    let t = 0;
    const jf = slowJellyfin();
    const guests: GuestService = await startGuestServer({ port: 0, host: '127.0.0.1', baseUrl: 'https://night.example.com', webDir: await tempDir() });
    let night: GuestNight | null = null;
    const engine = new NightEngine({ onChange: () => night?.changed() });
    night = new GuestNight({ engine, guests, access: () => ({ session: jf.session, userId: 'u1' }), art: async () => null, now: () => t, filmsTtlMs: 60_000 });
    closers.push(() => engine.close(), () => guests.close());
    engine.join('ha:ada', 'ha', 'Ada');
    expect(await night.command({ id: 'ada', name: 'Ada' }, { type: 'night2.host.guestlink' })).toMatchObject({ ok: true });
    expect(jf.calls()).toBe(1); // ready before the first guest arrives
    const pending = night.bridge.filmsTonight();
    await tick();
    jf.answer();
    const all = await pending;
    expect(all).toHaveLength(900);
    // Every poster request asks: the same list comes back until the engine changes.
    for (let i = 0; i < 50; i++) expect(await night.bridge.filmsTonight()).toBe(all);
    expect(engine.setFilters('ha:ada', { maxRating: 'PG' }).ok).toBe(true);
    const pg = await night.bridge.filmsTonight();
    expect(pg).not.toBe(all);
    expect(pg).toHaveLength(450);
    t = 61_000;
    expect(await night.bridge.filmsTonight()).toBe(pg);
    expect(await night.bridge.filmsTonight()).toBe(pg);
    expect(jf.calls()).toBe(2);
  });
});
