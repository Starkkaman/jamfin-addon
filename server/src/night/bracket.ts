// Single-elimination bracket (port of Jamfin's Bracket): entries, seeding with random byes, round names, play order.
import { randInt, shuffle, type Rng } from './rules.js';

/** One film in the bracket; `by` = every player who picked it, in pick order. */
export interface Entry<F extends { id: string }> {
  film: F;
  by: string[];
}

export type How = 'votes' | 'coin' | 'skip';

/** Entry indexes; a null side is a bye (round 1) or not decided yet (later rounds). */
export interface Match {
  a: number | null;
  b: number | null;
  winner: number | null;
  votes: [number, number] | null;
  how: How | null;
}

export interface Bracket<F extends { id: string }> {
  entries: Entry<F>[];
  rounds: Match[][];
}

export type At = [round: number, index: number];

const blank = (a: number | null = null, b: number | null = null): Match => ({ a, b, winner: null, votes: null, how: null });

export const isBye = (m: Match) => (m.a === null) !== (m.b === null);
export const isReady = (m: Match) => m.a !== null && m.b !== null && m.winner === null;

/** Distinct films from every player's picks (players in `order`), in first-pick order; duplicates merge. */
export function entries<F extends { id: string }>(picks: ReadonlyMap<string, readonly F[]>, order: readonly string[]): Entry<F>[] {
  const out = new Map<string, Entry<F>>();
  for (const p of order) {
    for (const f of picks.get(p) ?? []) {
      const e = out.get(f.id) ?? { film: f, by: [] };
      if (!e.by.includes(p)) e.by.push(p);
      out.set(f.id, e);
    }
  }
  return [...out.values()];
}

/** First-round slots: the next power of 2 (at least 2). */
export function slots(n: number): number {
  let s = 2;
  while (s < n) s *= 2;
  return s;
}

const sameBy = (x: Entry<{ id: string }>, y: Entry<{ id: string }>) =>
  x.by.length === y.by.length && x.by.every((p) => y.by.includes(p));

/** Swaps first-round opponents so one player's own films don't meet straight away, where a swap can avoid it. */
function avoidSamePicker(pairs: [number | null, number | null][], es: Entry<{ id: string }>[]) {
  const clash = ([a, b]: [number | null, number | null]) => a !== null && b !== null && sameBy(es[a]!, es[b]!);
  for (let i = 0; i < pairs.length; i++) {
    if (!clash(pairs[i]!)) continue;
    for (let j = 0; j < pairs.length; j++) {
      if (j === i || pairs[j]![1] === null) continue;
      const swapped: [number | null, number | null] = [pairs[i]![0], pairs[j]![1]];
      const other: [number | null, number | null] = [pairs[j]![0], pairs[i]![1]];
      if (!clash(swapped) && !clash(other)) {
        pairs[i] = swapped;
        pairs[j] = other;
        break;
      }
    }
  }
  return pairs;
}

function settle(rounds: Match[][], [r, i]: At, m: Match): Match[][] {
  const out = rounds.map((ms) => ms.map((x) => ({ ...x })));
  out[r]![i] = m;
  if (m.winner !== null && r + 1 < out.length) {
    const n = out[r + 1]![i >> 1]!;
    out[r + 1]![i >> 1] = i % 2 === 0 ? { ...n, a: m.winner } : { ...n, b: m.winner };
  }
  return out;
}

/** Seeds `es` (at least 2) at random; byes go straight to round 2. */
export function seed<F extends { id: string }>(es: Entry<F>[], rng: Rng): Bracket<F> {
  if (es.length < 2) throw new Error('a bracket needs two films');
  const size = slots(es.length);
  const byes = size - es.length;
  const order = shuffle(es.map((_, i) => i), rng);
  const pairs: [number | null, number | null][] = [];
  order.slice(0, byes).forEach((x) => pairs.push([x, null]));
  const rest = order.slice(byes);
  for (let k = 0; k < rest.length; k += 2) pairs.push([rest[k]!, rest[k + 1]!]);
  const placed = avoidSamePicker(shuffle(pairs, rng), es);
  let rounds: Match[][] = [placed.map(([a, b]) => blank(a, b))];
  for (let n = size / 4; n >= 1; n /= 2) rounds.push(Array.from({ length: n }, () => blank()));
  placed.forEach(([a, b], i) => {
    if (a !== null && b === null) rounds = settle(rounds, [0, i], { a, b: null, winner: a, votes: null, how: null });
  });
  return { entries: es, rounds };
}

export function matchAt<F extends { id: string }>(b: Bracket<F>, [r, i]: At): Match {
  return b.rounds[r]![i]!;
}

/** The next matchup to play: round by round, top to bottom. */
export function nextMatch<F extends { id: string }>(b: Bracket<F>): At | null {
  for (let r = 0; r < b.rounds.length; r++) {
    const i = b.rounds[r]!.findIndex(isReady);
    if (i >= 0) return [r, i];
  }
  return null;
}

/** Matches that need a vote (not round-1 byes), in play order ("Match 3 of 7"). Later rounds always count: a side
 *  still waiting for its winner is not a bye. */
export function playable<F extends { id: string }>(b: Bracket<F>): At[] {
  const out: At[] = [];
  b.rounds.forEach((ms, r) => ms.forEach((m, i) => { if (r > 0 || !isBye(m)) out.push([r, i]); }));
  return out;
}

export function roundName<F extends { id: string }>(b: Bracket<F>, r: number): string {
  switch (b.rounds.length - 1 - r) {
    case 0: return 'Final';
    case 1: return 'Semi-final';
    case 2: return 'Quarter-final';
    default: return `Round ${r + 1}`;
  }
}

export function champion<F extends { id: string }>(b: Bracket<F>): number | null {
  const last = b.rounds[b.rounds.length - 1]!;
  return last.length === 1 ? last[0]!.winner : null;
}

/** Settles `at` for `winner` (one of its sides) and carries it into the next round. */
export function decide<F extends { id: string }>(b: Bracket<F>, at: At, winner: number, votes: [number, number] | null, how: How): Bracket<F> {
  const m = matchAt(b, at);
  if (!isReady(m) || (winner !== m.a && winner !== m.b)) throw new Error('not a side of this match');
  return { ...b, rounds: settle(b.rounds, at, { ...m, winner, votes, how }) };
}

/** A coin: 0 or 1. */
export const coin = (rng: Rng): 0 | 1 => (randInt(rng, 2) === 0 ? 0 : 1);
