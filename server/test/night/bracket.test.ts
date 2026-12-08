import { describe, expect, it } from 'vitest';
import { champion, decide, entries, isBye, matchAt, nextMatch, playable, roundName, seed, slots, type Entry } from '../../src/night/bracket.js';
import { seeded } from '../../src/night/rules.js';

type F = { id: string };
const f = (id: string): F => ({ id });

function picksFor(players: number, each: number, offset = 0) {
  const m = new Map<string, F[]>();
  const order: string[] = [];
  for (let p = 0; p < players; p++) {
    order.push(`p${p}`);
    m.set(`p${p}`, Array.from({ length: each }, (_, k) => f(`f${offset + p * each + k}`)));
  }
  return { m, order };
}

function playOut(es: Entry<F>[], seedNo: number) {
  const rng = seeded(seedNo);
  let b = seed(es, rng);
  let played = 0;
  for (let at = nextMatch(b); at; at = nextMatch(b)) {
    const m = matchAt(b, at);
    b = decide(b, at, rng() < 0.5 ? m.a! : m.b!, [1, 0], 'votes');
    played++;
  }
  return { b, played };
}

describe('night bracket', () => {
  it('slots are the next power of two', () => {
    expect([2, 3, 4, 5, 8, 9, 12, 13, 24].map(slots)).toEqual([2, 4, 4, 8, 8, 16, 16, 16, 32]);
  });

  it('every size from 2 to 60 films: byes go to round 2, n-1 matches, one champion', () => {
    for (let n = 2; n <= 60; n++) {
      for (let s = 1; s <= 5; s++) {
        const es = Array.from({ length: n }, (_, i): Entry<F> => ({ film: f(`f${i}`), by: [`p${i % 7}`] }));
        const b0 = seed(es, seeded(n * 100 + s));
        const r1 = b0.rounds[0]!;
        const byes = r1.filter(isBye);
        expect(r1.length).toBe(slots(n) / 2);
        expect(byes.length).toBe(slots(n) - n);
        // A bye's film is already in round 2 and never needs a vote.
        for (const [i, m] of r1.entries()) {
          if (!isBye(m)) continue;
          expect(m.winner).toBe(m.a);
          if (b0.rounds.length > 1) {
            const up = b0.rounds[1]![i >> 1]!;
            expect(i % 2 === 0 ? up.a : up.b).toBe(m.a);
          }
        }
        // Every film appears exactly once in round 1.
        const seen = r1.flatMap((m) => [m.a, m.b]).filter((x) => x !== null).sort((a, b) => a! - b!);
        expect(seen).toEqual(es.map((_, i) => i));
        expect(playable(b0).length).toBe(n - 1);
        const { b, played } = playOut(es, s);
        expect(played).toBe(n - 1);
        expect(champion(b)).not.toBeNull();
      }
    }
  });

  it('duplicates merge in first-pick order and credit every picker', () => {
    const m = new Map<string, F[]>([
      ['p1', [f('x'), f('y')]],
      ['p2', [f('y'), f('z')]],
      ['p3', [f('x'), f('y')]],
    ]);
    const es = entries(m, ['p1', 'p2', 'p3']);
    expect(es.map((e) => e.film.id)).toEqual(['x', 'y', 'z']);
    expect(es.map((e) => e.by)).toEqual([['p1', 'p3'], ['p1', 'p2', 'p3'], ['p2']]);
  });

  it("one player's own films don't meet in round 1 when a swap avoids it (property)", () => {
    for (let players = 2; players <= 12; players++) {
      for (let s = 0; s < 40; s++) {
        const { m, order } = picksFor(players, 2);
        const es = entries(m, order);
        const b = seed(es, seeded(players * 1000 + s));
        const real = b.rounds[0]!.filter((x) => !isBye(x));
        if (real.length < 2) continue;
        for (const x of real) expect(es[x.a!]!.by).not.toEqual(es[x.b!]!.by);
      }
    }
  });

  it('round names count from the final', () => {
    const es = Array.from({ length: 12 }, (_, i): Entry<F> => ({ film: f(`f${i}`), by: ['p'] }));
    const b = seed(es, seeded(1));
    expect(b.rounds.map((_, r) => roundName(b, r))).toEqual(['Round 1', 'Quarter-final', 'Semi-final', 'Final']);
  });

  it('matches play round by round, top to bottom', () => {
    const es = Array.from({ length: 8 }, (_, i): Entry<F> => ({ film: f(`f${i}`), by: [`p${i}`] }));
    let b = seed(es, seeded(9));
    const order: string[] = [];
    for (let at = nextMatch(b); at; at = nextMatch(b)) {
      order.push(at.join(':'));
      b = decide(b, at, matchAt(b, at).a!, [0, 0], 'coin');
    }
    expect(order).toEqual(['0:0', '0:1', '0:2', '0:3', '1:0', '1:1', '2:0']);
  });

  it('refuses a winner that is not a side', () => {
    const es = Array.from({ length: 2 }, (_, i): Entry<F> => ({ film: f(`f${i}`), by: [`p${i}`] }));
    const b = seed(es, seeded(2));
    expect(() => decide(b, [0, 0], 7, null, 'votes')).toThrow();
  });
});
