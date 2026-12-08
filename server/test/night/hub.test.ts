// night2.* through the hub: per-viewer views pushed to HA-user sockets, films from the viewer's own Jellyfin, the HA event.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ingressSocket, type IngressSocket } from '../../../test/fake-ha/src/ingress.js';
import type { NightFilmsReply, NightThemesReply, NightView } from '../../src/night/protocol.js';
import { ADA, BRAM, CLEO, link, startStack, until, type Stack } from '../helpers.js';

type M = Record<string, unknown>;

describe('night2 via the hub', () => {
  let s: Stack;
  const open: IngressSocket[] = [];
  let seq = 0;
  const connect = async (user = ADA) => {
    const c = ingressSocket(s.wsUrl, { user });
    open.push(c);
    await c.next((m) => m.type === 'night2');
    return c;
  };
  const cmd = async (c: IngressSocket, msg: M) => {
    const id = ++seq;
    c.send({ ...msg, id });
    return c.next((m) => m.type === 'result' && m.id === id);
  };
  const view = (c: IngressSocket, pred: (v: NightView) => boolean) => c.next((m) => m.type === 'night2' && pred(m.view as NightView)).then((m) => m.view as NightView);

  beforeAll(async () => {
    s = await startStack();
    await link(s, ADA.id, 'Ada');
    await link(s, BRAM.id, 'Bram');
  });
  afterEach(() => {
    for (const c of open.splice(0)) c.close();
  });
  afterAll(() => s.close());

  it('lobby, secret picks, films that fit, the HA event', async () => {
    const ada = await connect(ADA);
    const bram = await connect(BRAM);
    expect(await cmd(bram, { type: 'night2.view' })).toMatchObject({ ok: true, data: { phase: 'idle', me: null } });

    expect(await cmd(ada, { type: 'night2.join' })).toMatchObject({ ok: true });
    const seen = await view(bram, (v) => v.phase === 'lobby');
    expect(seen.players).toMatchObject([{ name: 'Ada', host: true, picks: 0 }]);
    expect(seen.me).toBeNull();
    await until(() => s.ha.commands.includes('fire_event'));

    expect(await cmd(bram, { type: 'night2.join', name: 'B' })).toMatchObject({ ok: true });

    const themes = (await cmd(ada, { type: 'night2.themes' })).data as NightThemesReply;
    expect(themes.themes[0]).toMatchObject({ id: 'any', kind: 'any' });
    expect(themes.themes.some((t) => t.kind === 'genre')).toBe(true);

    const films = (await cmd(ada, { type: 'night2.films', limit: 5 })).data as NightFilmsReply;
    expect(films.films).toHaveLength(5);
    expect(films.total).toBeGreaterThan(5);
    const ok = await cmd(ada, { type: 'night2.pick', filmId: films.films[0]!.id });
    expect(ok).toMatchObject({ ok: true });
    expect(await cmd(ada, { type: 'night2.pick', filmId: 'nope' })).toMatchObject({ ok: false, code: 'unknown_film' });

    // Bram sees Ada's count, never the film.
    const bv = await view(bram, (v) => v.players.some((p) => p.name === 'Ada' && p.picks === 1));
    expect(JSON.stringify(bv)).not.toContain(films.films[0]!.id);
    const av = await view(ada, (v) => (v.me?.picks.length ?? 0) === 1);
    expect(av.me!.picks[0]!.id).toBe(films.films[0]!.id);

    // Host only; not linked.
    expect(await cmd(bram, { type: 'night2.host.end' })).toMatchObject({ ok: false, code: 'host_only' });
    const cleo = await connect(CLEO);
    expect(await cmd(cleo, { type: 'night2.films' })).toMatchObject({ ok: false, code: 'not_linked' });

    expect(await cmd(ada, { type: 'night2.host.end' })).toMatchObject({ ok: true });
    await view(bram, (v) => v.phase === 'idle');
  });

  it('Open in Jellyfin: the champion on the Jellyfin web app, for HA users only after the final', async () => {
    const ada = await connect(ADA);
    expect(await cmd(ada, { type: 'night2.jellyfin' })).toMatchObject({ ok: false, code: 'not_now' });
    expect(await cmd(ada, { type: 'night2.join' })).toMatchObject({ ok: true });
    const films = (await cmd(ada, { type: 'night2.films', limit: 2 })).data as NightFilmsReply;
    for (const f of films.films) expect(await cmd(ada, { type: 'night2.pick', filmId: f.id })).toMatchObject({ ok: true });
    expect(await cmd(ada, { type: 'night2.jellyfin' })).toMatchObject({ ok: false, code: 'not_now' });
    let v: NightView = (await cmd(ada, { type: 'night2.view' })).data as NightView;
    for (let i = 0; i < 20 && v.phase !== 'champion'; i++) {
      await cmd(ada, { type: v.phase === 'match' || v.phase === 'tie' ? 'night2.host.flip' : 'night2.host.show' });
      v = (await cmd(ada, { type: 'night2.view' })).data as NightView;
    }
    expect(v.phase).toBe('champion');
    const id = v.champion!.film.id;
    expect(await cmd(ada, { type: 'night2.jellyfin' })).toMatchObject({ ok: true, data: { url: `${s.jf.url}/web/#/details?id=${id}` } });
    expect(await cmd(ada, { type: 'night2.host.end' })).toMatchObject({ ok: true });
  });
});
