import { beforeEach, describe, expect, it } from 'vitest';
import { NightEngine, type NightPhaseEvent } from '../../src/night/engine.js';
import { NightRules, seeded } from '../../src/night/rules.js';
import type { NightView } from '../../src/night/protocol.js';
import { FakeTime, film } from './fakes.js';

let t: FakeTime;
let e: NightEngine;
let phases: NightPhaseEvent[];
let changes: number;

function make(seed = 1) {
  t = new FakeTime();
  phases = [];
  changes = 0;
  e = new NightEngine({ clock: t.clock, timers: t, rng: seeded(seed), onPhase: (p) => phases.push(p), onChange: () => changes++ });
}

const seat = (i: number) => `ha:user-${i}`;

/** n players joined (player i = seat(i)); auto off so picks don't start the night. */
function lobby(n: number, opts: { auto?: boolean; picks?: number } = {}) {
  for (let i = 1; i <= n; i++) expect(e.join(seat(i), 'ha', `Player ${i}`)).toEqual({ ok: true });
  if (opts.picks) expect(e.setPicksEach(seat(1), opts.picks).ok).toBe(true);
  if (opts.auto === false) expect(e.setAuto(seat(1), false).ok).toBe(true);
}

/** Every player picks `each` distinct films. */
function pickAll(n: number, each = 2) {
  for (let i = 1; i <= n; i++) for (let k = 0; k < each; k++) expect(e.pick(seat(i), film(i * 10 + k)).ok).toBe(true);
}

/** Every leak check a view must pass for a non-owner. */
function assertNoLeak(v: NightView, otherFilmIds: string[]) {
  const json = JSON.stringify({ ...v, me: null });
  for (const id of otherFilmIds) expect(json).not.toContain(id);
}

beforeEach(() => make());

describe('night engine: players', () => {
  it('the first joiner hosts; rejoin by the same seat keeps the seat (no duplicate)', () => {
    lobby(2);
    expect(e.phase()).toBe('lobby');
    expect(phases).toEqual([{ phase: 'lobby' }]);
    expect(e.view(seat(1)).me).toMatchObject({ id: 'p1', host: true });
    expect(e.join(seat(2), 'ha', 'New Name').ok).toBe(true);
    const v = e.view(seat(2));
    expect(v.players.map((p) => p.name)).toEqual(['Player 1', 'New Name']);
    expect(v.me?.id).toBe('p2');
  });

  it('names are cleaned, capped at 20 and unique (case aside)', () => {
    expect(e.join(seat(1), 'ha', '  \u0007 ')).toEqual({ ok: false, code: 'name' });
    expect(e.join(seat(1), 'ha', '  A   very  long name that goes on  ').ok).toBe(true);
    expect(e.view(seat(1)).me?.name).toBe('A very long name tha');
    expect(e.join(seat(2), 'ha', 'a VERY long name tha')).toEqual({ ok: false, code: 'name_taken' });
  });

  it('a guest cannot open a night', () => {
    expect(e.join('guest:x', 'guest', 'Visitor')).toEqual({ ok: false, code: 'no_night' });
  });

  it('12 players at most, 60 joins per night', () => {
    lobby(12);
    expect(e.join(seat(13), 'ha', 'Thirteen')).toEqual({ ok: false, code: 'full' });
    for (let i = 0; i < 48; i++) {
      expect(e.leave(seat(12)).ok).toBe(true);
      expect(e.join(seat(12), 'ha', 'Again').ok).toBe(true);
    }
    expect(e.leave(seat(12)).ok).toBe(true);
    expect(e.join(seat(12), 'ha', 'Again')).toEqual({ ok: false, code: 'joins' });
  });

  it('host hands over and takes players out; a leaving host passes the role on', () => {
    lobby(3);
    expect(e.handOver(seat(2), 'p3')).toEqual({ ok: false, code: 'host_only' });
    expect(e.handOver(seat(1), 'p2').ok).toBe(true);
    expect(e.start(seat(1))).toEqual({ ok: false, code: 'host_only' });
    expect(e.takeOut(seat(2), 'p3').ok).toBe(true);
    expect(e.view(seat(3)).me).toBeNull();
    // taken out = out for the night: the same seat can't join again (a guest reloading its link)
    expect(e.join(seat(3), 'guest', 'Back again')).toEqual({ ok: false, code: 'gone' });
    expect(e.view(seat(1)).players).toHaveLength(2);
    expect(e.leave(seat(2)).ok).toBe(true);
    expect(e.view(seat(1)).me?.host).toBe(true);
    expect(e.leave(seat(1)).ok).toBe(true);
    expect(e.phase()).toBe('idle');
  });

  it('away after 45 s without a heartbeat; dropped after 180 s in the lobby with no picks', () => {
    lobby(3, { auto: false });
    e.pick(seat(3), film(1));
    t.advance(30_000);
    e.heartbeat(seat(1));
    t.advance(20_000);
    let v = e.view(seat(1));
    expect(v.players.map((p) => p.away)).toEqual([false, true, true]);
    e.heartbeat(seat(2));
    expect(e.view(seat(1)).players[1]!.away).toBe(false);
    t.advance(NightRules.DROP_MS);
    v = e.view(null);
    // p1 and p2 never picked and went quiet: dropped; p3 picked: kept (away).
    expect(v.players.map((p) => [p.id, p.away])).toEqual([['p3', true]]);
    expect(v.players[0]!.host).toBe(true);
  });
});

describe('night engine: picks and secrecy', () => {
  it('picks are secret before the bracket: counts only, own picks for the owner', () => {
    lobby(3, { auto: false });
    e.pick(seat(1), film(1));
    e.pick(seat(2), film(2));
    e.pick(seat(2), film(1)); // same film as p1
    const v3 = e.view(seat(3));
    expect(v3.players.map((p) => p.picks)).toEqual([1, 2, 0]);
    expect(v3.entries).toEqual([]);
    assertNoLeak(v3, ['film-1', 'film-2']);
    const v1 = e.view(seat(1));
    expect(v1.me?.picks.map((f) => f.id)).toEqual(['film-1']);
    expect(JSON.stringify(v1)).not.toContain('film-2');
    expect(e.view(null).canStart).toBe(false);
    expect(e.view(seat(2)).canStart).toBe(false);
    expect(e.view(seat(1)).canStart).toBe(true);
  });

  it('picks: no doubles, at most picksEach, only fitting films, lobby only', () => {
    lobby(2, { auto: false });
    expect(e.pick(seat(1), film(1)).ok).toBe(true);
    expect(e.pick(seat(1), film(1))).toEqual({ ok: false, code: 'already' });
    expect(e.pick(seat(1), film(2)).ok).toBe(true);
    expect(e.pick(seat(1), film(3))).toEqual({ ok: false, code: 'picks_full' });
    expect(e.setFilters(seat(1), { maxRating: 'G' }).ok).toBe(true);
    expect(e.pick(seat(2), film(4))).toEqual({ ok: false, code: 'unfit' });
    expect(e.pick('ha:stranger', film(5))).toEqual({ ok: false, code: 'not_joined' });
    expect(e.setPicksEach(seat(1), 9).ok).toBe(true);
    expect(e.view(null).picksEach).toBe(5);
  });

  it('a theme change drops picks that no longer fit and tells only their owner', () => {
    lobby(2, { auto: false });
    e.pick(seat(1), film(1, { genres: ['Horror'] }));
    e.pick(seat(1), film(2, { genres: ['Comedy'] }));
    e.pick(seat(2), film(3, { genres: ['Comedy'] }));
    expect(e.setTheme(seat(1), 'genre:Comedy').ok).toBe(true);
    const v1 = e.view(seat(1));
    expect(v1.theme).toMatchObject({ id: 'genre:Comedy', kind: 'genre' });
    expect(v1.me?.picks.map((f) => f.id)).toEqual(['film-2']);
    expect(v1.me?.dropped.map((f) => f.id)).toEqual(['film-1']);
    expect(e.view(seat(2)).me?.dropped).toEqual([]);
    assertNoLeak(e.view(seat(2)), ['film-1', 'film-2']);
    // Picking again clears the notice.
    e.pick(seat(1), film(4));
    expect(e.view(seat(1)).me?.dropped).toEqual([]);
  });
});

describe('night engine: the game', () => {
  it('starts by itself when everyone present has all picks; reveal, then the first matchup opens', () => {
    lobby(2);
    pickAll(2);
    expect(e.phase()).toBe('bracket');
    const v = e.view(seat(1));
    expect(v.entries).toHaveLength(4);
    expect(v.entries.every((x) => x.pickedBy.length === 1)).toBe(true);
    expect(v.introMs).toBeGreaterThan(0);
    expect(v.countdown).toMatchObject({ kind: 'open', ms: NightRules.OPEN_MS });
    expect(v.countdown!.waitMs).toBe(v.introMs);
    t.advance(v.countdown!.leftMs - 1);
    expect(e.phase()).toBe('bracket');
    t.advance(1);
    expect(e.phase()).toBe('match');
  });

  it('auto start needs only one present player with all picks (Jamfin v3 allPicked)', () => {
    lobby(1);
    pickAll(1);
    expect(e.view(seat(1)).phase).toBe('bracket');
  });

  it('auto start waits for away players to be ignored, not for them to pick', () => {
    lobby(3);
    e.pick(seat(3), film(99));
    t.advance(NightRules.AWAY_MS - 1000);
    e.heartbeat(seat(1));
    e.heartbeat(seat(2));
    t.advance(5000); // p3 away now
    pickAll(2);
    expect(e.phase()).toBe('bracket');
  });

  it('votes are hidden until the result; results countdown; majority wins; picked-by shown', () => {
    lobby(3, { picks: 1 });
    pickAll(3, 1); // 3 films: one bye
    t.advance(e.view(null).countdown!.leftMs);
    expect(e.phase()).toBe('match');
    const m = e.view(seat(1)).match!;
    expect(m).toMatchObject({ no: 1, of: 2, voters: 3, voted: 0, round: 'Semi-final' });
    expect(e.vote(seat(1), 0).ok).toBe(true);
    expect(e.vote(seat(2), 1).ok).toBe(true);
    const v2 = e.view(seat(2));
    expect(v2.me?.vote).toBe(1);
    expect(v2.players.map((p) => p.voted)).toEqual([true, true, false]);
    expect(v2.last).toBeNull();
    expect(JSON.stringify(v2)).not.toMatch(/"votes"/);
    expect(e.phase()).toBe('match');
    e.vote(seat(3), 1);
    expect(e.phase()).toBe('countdown');
    expect(e.view(null).countdown).toMatchObject({ kind: 'results', leftMs: NightRules.RESULTS_MS });
    // Changing a vote keeps the count running.
    t.advance(1000);
    e.vote(seat(3), 0);
    e.vote(seat(3), 1);
    expect(e.view(null).countdown!.leftMs).toBe(2000);
    t.advance(2000);
    expect(e.phase()).toBe('reveal');
    const r = e.view(seat(1));
    expect(r.last).toEqual({ winner: m.b, loser: m.a, votes: [1, 2], how: 'votes' });
    expect(r.countdown).toMatchObject({ kind: 'next', ms: NightRules.NEXT_MS });
    t.advance(NightRules.NEXT_MS);
    expect(e.phase()).toBe('bracket');
    t.advance(NightRules.OPEN_MS);
    expect(e.phase()).toBe('match');
    expect(e.view(null).match).toMatchObject({ no: 2, of: 2, round: 'Final' });
  });

  it('a tie arms the coin: "Tied! Coin flip in 5", then the coin decides', () => {
    lobby(2, { picks: 1 });
    pickAll(2, 1);
    t.advance(e.view(null).countdown!.leftMs);
    e.vote(seat(1), 0);
    e.vote(seat(2), 1);
    t.advance(NightRules.RESULTS_MS);
    expect(e.phase()).toBe('tie');
    expect(e.view(null).countdown).toMatchObject({ kind: 'coin', ms: NightRules.COIN_MS });
    expect(e.vote(seat(1), 1)).toEqual({ ok: false, code: 'not_now' });
    t.advance(NightRules.COIN_MS);
    expect(e.phase()).toBe('reveal');
    expect(e.view(null).last).toMatchObject({ how: 'coin', votes: [1, 1] });
    t.advance(NightRules.NEXT_MS);
    expect(e.phase()).toBe('champion');
    const champ = e.view(seat(2)).champion!;
    expect(champ.pickedBy).toHaveLength(1);
    expect(e.championFilm()?.id).toBe(champ.film.id);
    expect(phases.at(-1)).toEqual({ phase: 'champion', jellyfinItemId: champ.film.id, title: champ.film.title });
    expect(phases.map((p) => p.phase)).toEqual(['lobby', 'bracket', 'match', 'countdown', 'tie', 'reveal', 'champion']);
  });

  it('away players are not counted for everyone voted, but their vote counts', () => {
    lobby(3, { picks: 1 });
    pickAll(3, 1);
    t.advance(e.view(null).countdown!.leftMs);
    e.vote(seat(3), 1);
    e.heartbeat(seat(1));
    e.heartbeat(seat(2));
    t.advance(NightRules.AWAY_MS - 4000); // p1/p2 seen recently, p3 quiet since join
    e.heartbeat(seat(1));
    e.heartbeat(seat(2));
    t.advance(NightRules.SWEEP_MS * 2); // the next sweeps see p3 quiet for 45 s+
    expect(e.view(null).players.map((p) => p.away)).toEqual([false, false, true]);
    expect(e.view(null).match).toMatchObject({ voters: 3, voted: 1 }); // away but voted: still counted
    e.vote(seat(1), 1);
    e.vote(seat(2), 1);
    expect(e.phase()).toBe('countdown');
  });

  it('an away player who has not voted does not hold up the round', () => {
    lobby(3, { picks: 1 });
    pickAll(3, 1);
    t.advance(e.view(null).countdown!.leftMs);
    for (let k = 0; k < 10; k++) {
      t.advance(5000);
      e.heartbeat(seat(1));
      e.heartbeat(seat(2));
    }
    expect(e.view(null).players[2]!.away).toBe(true);
    e.vote(seat(1), 0);
    e.vote(seat(2), 0);
    expect(e.phase()).toBe('countdown');
  });

  it('host controls: show now, flip now, revote, pause/resume, end', () => {
    lobby(2, { picks: 1 });
    pickAll(2, 1);
    expect(e.show(seat(2))).toEqual({ ok: false, code: 'host_only' });
    expect(e.show(seat(1)).ok).toBe(true); // skips the reveal wait: opens the match
    expect(e.phase()).toBe('match');
    expect(e.show(seat(1)).ok).toBe(true); // ends the vote early: 0–0 tie
    expect(e.phase()).toBe('tie');
    expect(e.revote(seat(1)).ok).toBe(true);
    expect(e.phase()).toBe('match');
    expect(e.view(null).match?.sudden).toBe(true);
    expect(e.pause(seat(1), true).ok).toBe(true);
    e.vote(seat(1), 0);
    e.vote(seat(2), 0);
    expect(e.view(null).countdown).toBeNull();
    t.advance(60_000);
    e.heartbeat(seat(1));
    e.heartbeat(seat(2));
    expect(e.phase()).toBe('match');
    expect(e.pause(seat(1), false).ok).toBe(true);
    expect(e.view(null).countdown).toMatchObject({ kind: 'results', leftMs: NightRules.RESULTS_MS });
    expect(e.flip(seat(1)).ok).toBe(true);
    expect(e.view(null).last?.how).toBe('skip');
    expect(e.end(seat(1)).ok).toBe(true);
    expect(e.phase()).toBe('idle');
    expect(phases.at(-1)).toEqual({ phase: 'idle' });
  });

  it('advance on its own off: every step waits for the host', () => {
    lobby(2, { auto: false, picks: 1 });
    pickAll(2, 1);
    expect(e.phase()).toBe('lobby');
    expect(e.start(seat(1)).ok).toBe(true);
    t.advance(60_000);
    expect(e.phase()).toBe('bracket');
    e.show(seat(1));
    e.vote(seat(1), 0);
    e.vote(seat(2), 0);
    t.advance(60_000);
    expect(e.phase()).toBe('match');
    e.show(seat(1));
    expect(e.phase()).toBe('reveal');
    e.show(seat(1));
    expect(e.phase()).toBe('champion');
  });

  it('start needs two distinct films (duplicates merge)', () => {
    lobby(2, { auto: false });
    e.pick(seat(1), film(1));
    e.pick(seat(2), film(1));
    expect(e.start(seat(1))).toEqual({ ok: false, code: 'not_now' });
    e.pick(seat(2), film(2));
    expect(e.start(seat(1)).ok).toBe(true);
    const v = e.view(null);
    expect(v.entries.map((x) => x.pickedBy.map((p) => p.name))).toEqual([['Player 1', 'Player 2'], ['Player 2']]);
  });

  it('secrecy property: before the bracket no view holds another player\'s pick', () => {
    for (let s = 1; s <= 20; s++) {
      make(s);
      const n = 2 + (s % 9);
      lobby(n, { auto: false });
      const mine = new Map<number, string[]>();
      for (let i = 1; i <= n; i++) {
        const k = (s + i) % 3;
        const ids: string[] = [];
        for (let j = 0; j < k; j++) { e.pick(seat(i), film(i * 100 + j)); ids.push(`film-${i * 100 + j}`); }
        mine.set(i, ids);
      }
      for (let i = 1; i <= n + 1; i++) {
        const others = [...mine.entries()].filter(([o]) => o !== i).flatMap(([, ids]) => ids);
        const json = JSON.stringify(e.view(seat(i)));
        for (const id of others) expect(json).not.toContain(id);
      }
    }
  });
});
