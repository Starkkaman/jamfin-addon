// GuestNight: the guest bridge over the real night engine (night ids, host-only links, guest seats, tonight's films
// from the link owner's library, no hosting for guests, links revoked when the night ends).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JellyfinSession, JfItem } from '../src/jellyfin.js';
import { NightEngine } from '../src/night/engine.js';
import { GuestNight } from '../src/guest/night-bridge.js';
import { startGuestServer, type GuestService } from '../src/guest/server.js';
import { tempDir } from './helpers.js';
import { PNG } from './guest-fake.js';

const ITEMS: JfItem[] = [
  { Id: 'f1', Name: 'The Lantern Keeper', ProductionYear: 2011, OfficialRating: 'PG', Genres: ['Drama'] },
  { Id: 'f2', Name: 'Glass Orchard', ProductionYear: 2003, OfficialRating: 'PG-13', Genres: ['Drama'] },
  { Id: 'f3', Name: 'Comet Over Millbrook', ProductionYear: 1998, OfficialRating: 'G', Genres: ['Comedy'] },
] as JfItem[];

describe('GuestNight over the engine', () => {
  let engine: NightEngine;
  let guests: GuestService;
  let night: GuestNight;
  let linked: Set<string>;
  let arts: string[];

  beforeEach(async () => {
    linked = new Set(['ada', 'bram']);
    arts = [];
    guests = await startGuestServer({ port: 0, host: '127.0.0.1', baseUrl: 'https://night.example.com', webDir: await tempDir() });
    engine = new NightEngine({ onChange: () => night?.changed() });
    night = new GuestNight({
      engine,
      guests,
      access: (id) => {
        if (!linked.has(id)) throw Object.assign(new Error('not linked'), { code: 'not_linked' });
        return { userId: `jf-${id}`, session: { items: async () => ({ Items: ITEMS, TotalRecordCount: ITEMS.length }) } as unknown as JellyfinSession };
      },
      art: async (_u, _d, id) => {
        arts.push(id);
        return { body: PNG, contentType: 'image/png' };
      },
    });
  });

  afterEach(async () => {
    engine.close();
    await guests.close();
  });

  const ada = { id: 'ada', name: 'Ada' };
  const bram = { id: 'bram', name: 'Bram' };
  const fetchLink = (url: string) => fetch(`http://127.0.0.1:${(guests as unknown as { port: number }).port}${new URL(url).pathname}`);

  it('makes links for the host only, while a night runs', async () => {
    expect(await night.command(ada, { type: 'night2.host.guestlink' })).toMatchObject({ ok: false, code: 'no_night' });
    expect(engine.join('ha:ada', 'ha', 'Ada').ok).toBe(true);
    expect(engine.join('ha:bram', 'ha', 'Bram').ok).toBe(true);
    expect(night.nightId).toMatch(/^n-/);
    expect(await night.command(bram, { type: 'night2.host.guestlink' })).toMatchObject({ ok: false, code: 'host_only' });
    const r = await night.command(ada, { type: 'night2.host.guestlink' });
    expect(r).toMatchObject({ ok: true, data: { url: expect.stringMatching(/^https:\/\/night\.example\.com\/j\//) } });
    expect(await night.command(ada, { type: 'night2.view' })).toBeNull();
  });

  it('seats guests in the real game, from the owner’s films that fit tonight', async () => {
    expect(await night.bridge.join('Gus', 'k1')).toMatchObject({ ok: false, code: 'no_night' });
    engine.join('ha:ada', 'ha', 'Ada');
    expect(engine.setFilters('ha:ada', { maxRating: 'PG' }).ok).toBe(true);
    const link = await night.command(ada, { type: 'night2.host.guestlink' });
    const url = (link as { data: { url: string } }).data.url;
    const j = await night.bridge.join('Gus', 'k1');
    expect(j.ok).toBe(true);
    const seat = (j as { seat: { playerId: string; name: string } }).seat;
    // Same key again = same seat.
    expect(await night.bridge.join('Gus', 'k1')).toEqual({ ok: true, seat });
    expect((await night.bridge.filmsTonight()).map((f) => f.id)).toEqual(['f1', 'f3']);
    const views: string[] = [];
    const off = night.bridge.onView(seat, (v) => views.push(`${v.phase}:${v.me?.picks.length}`));
    expect(await night.bridge.send(seat, { type: 'night2.pick', filmId: 'f1' })).toEqual({ ok: true });
    expect(await night.bridge.send(seat, { type: 'night2.pick', filmId: 'f2' })).toMatchObject({ ok: false, code: 'unfit' });
    expect(views).toEqual(['lobby:0', 'lobby:1']);
    off();
    expect(await night.bridge.artFor('f1')).toMatchObject({ contentType: 'image/png' });
    expect(arts).toEqual(['f1']);
    // Guests can't host.
    expect(await night.command(ada, { type: 'night2.host.handover', playerId: seat.playerId })).toMatchObject({ ok: false, code: 'bad_request' });
    // The night ends: the link goes with it.
    expect((await fetchLink(url)).status).toBe(503); // page not built in this temp dir, but the link is live
    const id = night.nightId;
    expect(engine.end('ha:ada').ok).toBe(true);
    expect(night.nightId).toBeNull();
    expect(id).not.toBeNull();
    expect((await fetchLink(url)).status).toBe(404);
  });
});
