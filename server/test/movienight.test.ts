import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { colourFor } from '../src/movienight.js';
import { DEMO_JOIN_URL, DEMO_NIGHT_FILMS, DEMO_PROFILES } from '../../test/fake-ha/src/fixture.js';
import { ingressSocket, type IngressSocket } from '../../test/fake-ha/src/ingress.js';
import { ADA, BRAM, CLEO, link, startStack, type Stack } from './helpers.js';

type M = Record<string, unknown>;
const SECRET = 'DEMO42'; // the token part of DEMO_JOIN_URL
const night = (m: M) => (m.state as { night: Record<string, unknown> } | null)?.night ?? {};

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(p)));
    else out.push(p);
  }
  return out;
}

describe('movie night', () => {
  let s: Stack;
  const open: IngressSocket[] = [];
  let seq = 0;
  const connect = async (user = ADA) => {
    const c = ingressSocket(s.wsUrl, { user });
    open.push(c);
    await c.next((m) => m.type === 'tv');
    return c;
  };
  const cmd = async (c: IngressSocket, msg: M) => {
    const id = ++seq;
    c.send({ ...msg, id });
    return c.next((m) => m.type === 'result' && m.id === id);
  };
  const entry = () => s.ha.home.tvs[0]!.configEntryId;
  beforeAll(async () => {
    s = await startStack();
    await link(s, BRAM.id, 'Bram');
  });
  afterEach(() => {
    for (const c of open.splice(0)) c.close();
  });
  afterAll(() => s.close());

  it('night.join without an open lobby: no_lobby', async () => {
    const c = await connect(CLEO);
    expect(await cmd(c, { type: 'night.join' })).toMatchObject({ ok: false, code: 'no_lobby' });
  });

  it('start as the host\'s profile; validation; control permission; phases; trailer; the join URL only to the asker', async () => {
    const prevLevel = process.env.JAMFIN_LOG_LEVEL;
    process.env.JAMFIN_LOG_LEVEL = 'debug';
    const logged: string[] = [];
    const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation((...a: unknown[]) => {
        logged.push(a.map(String).join(' '));
      }),
    );
    try {
      const host = await connect(BRAM);
      const admin = await connect(ADA);
      const guest = await connect(CLEO);

      // Validation first (no call reaches HA).
      const n = s.ha.calls.length;
      expect(await cmd(host, { type: 'night.start', theme: 'Disco', picksPerPlayer: 2 })).toMatchObject({ ok: false, code: 'bad_request' });
      expect(await cmd(host, { type: 'night.start', theme: null, picksPerPlayer: 6 })).toMatchObject({ ok: false, code: 'bad_request' });
      expect(await cmd(host, { type: 'night.start', theme: null, picksPerPlayer: 2, maxMinutes: 10 })).toMatchObject({ ok: false, code: 'bad_request' });
      expect(await cmd(host, { type: 'night.start', theme: null, picksPerPlayer: 2, maxRating: 'X' })).toMatchObject({ ok: false, code: 'bad_request' });
      expect(s.ha.calls.length).toBe(n);

      const started = await cmd(host, { type: 'night.start', theme: 'Rainy Sunday', picksPerPlayer: 3, maxRating: 'PG-13', maxMinutes: 120, unwatchedOnly: true });
      expect(started).toEqual({ type: 'result', id: seq, ok: true });
      expect(s.ha.calls.at(-1)).toMatchObject({
        domain: 'jamfin',
        service: 'start_movie_night',
        service_data: { config_entry_id: entry(), theme: 'Rainy Sunday', picks_per_player: 3, max_rating: 'PG-13', max_minutes: 120, unwatched_only: true, profile: DEMO_PROFILES[1]!.id },
      });

      // Everyone sees the lobby (no URL in it).
      for (const c of [host, admin, guest]) {
        const m = await c.next((x) => x.type === 'tv' && night(x).phase === 'lobby');
        expect(night(m)).toMatchObject({ joinable: true, theme: 'Rainy Sunday', host: 'Bram', picksPerPlayer: 3, players: [{ name: 'Bram', host: true }] });
      }

      // Only the host or an admin runs the night.
      const before = s.ha.calls.length;
      expect(await cmd(guest, { type: 'night.control', command: 'reveal' })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(s.ha.calls.length).toBe(before);
      expect(await cmd(host, { type: 'night.control', command: 'explode' })).toMatchObject({ ok: false, code: 'bad_request' });
      expect(await cmd(host, { type: 'night.control', command: 'reveal' })).toMatchObject({ ok: true });
      expect(s.ha.calls.at(-1)).toMatchObject({ service: 'movienight_control', service_data: { config_entry_id: entry(), command: 'reveal' } });
      const [a, b] = DEMO_NIGHT_FILMS;
      const revealed = await guest.next((x) => x.type === 'tv' && night(x).phase === 'reveal');
      expect(night(revealed)).toMatchObject({
        round: { number: 1, name: 'Final' },
        matchup: { a: { id: a, poster: `art/${a}/Primary?w=400`, title: 'The Lantern Keeper' }, b: { id: b, poster: `art/${b}/Primary?w=400` } },
      });
      expect(await cmd(admin, { type: 'night.control', command: 'show_now' })).toMatchObject({ ok: true });
      const match = await guest.next((x) => x.type === 'tv' && night(x).phase === 'match');
      expect(night(match).countdown).toMatchObject({ kind: 'vote', endsAt: expect.any(String) });

      // Trailers: anyone in the room.
      expect(await cmd(guest, { type: 'night.trailer', side: 'b' })).toMatchObject({ ok: true });
      expect(s.ha.calls.at(-1)).toMatchObject({ service: 'movienight_trailer', service_data: { config_entry_id: entry(), side: 'b' } });
      expect(await cmd(guest, { type: 'night.trailer', side: 'c' })).toMatchObject({ ok: false, code: 'bad_request' });

      // Join from the panel: URL + HA name + stable colour, to the asker only.
      const join = await cmd(guest, { type: 'night.join' });
      expect(join).toEqual({ type: 'result', id: seq, ok: true, data: { joinUrl: DEMO_JOIN_URL, name: 'Cleo', colour: colourFor(CLEO.id) } });
      expect(colourFor(CLEO.id)).toMatch(/^#[0-9a-f]{6}$/);
      expect(colourFor(CLEO.id)).toBe(colourFor(CLEO.id));

      expect(await cmd(host, { type: 'night.control', command: 'flip_now' })).toMatchObject({ ok: true });
      const champ = await admin.next((x) => x.type === 'tv' && night(x).phase === 'champion');
      expect(night(champ).champion).toMatchObject({ id: a, poster: `art/${a}/Primary?w=400` });
      expect(await cmd(admin, { type: 'night.control', command: 'end' })).toMatchObject({ ok: true });
      await guest.next((x) => x.type === 'tv' && night(x).phase === 'idle' && guest.messages.indexOf(x) > guest.messages.indexOf(champ));
      await new Promise((r) => setTimeout(r, 300));

      // The secret appears in exactly one message: the asker's night.join result.
      const carrying = (c: IngressSocket) => c.messages.filter((m) => JSON.stringify(m).includes(SECRET));
      expect(carrying(guest)).toEqual([join]);
      expect(carrying(host)).toEqual([]);
      expect(carrying(admin)).toEqual([]);
      expect(logged.length).toBeGreaterThan(0); // debug logging was on
      expect(logged.filter((l) => l.includes(SECRET))).toEqual([]);
      for (const f of await filesUnder(s.dataDir)) expect(await readFile(f, 'utf8')).not.toContain(SECRET);
    } finally {
      for (const sp of spies) sp.mockRestore();
      process.env.JAMFIN_LOG_LEVEL = prevLevel;
    }
  });

  it('the host of a past night can\'t run the next one; an admin can', async () => {
    const admin = await connect(ADA);
    const bram = await connect(BRAM);
    expect(await cmd(admin, { type: 'night.start', theme: null, picksPerPlayer: 1 })).toMatchObject({ ok: true });
    await bram.next((x) => x.type === 'tv' && night(x).phase === 'lobby');
    expect(await cmd(bram, { type: 'night.control', command: 'reveal' })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await cmd(admin, { type: 'night.control', command: 'end' })).toMatchObject({ ok: true });
  });
});
