// Movie night state machine run by the add-on (port of Jamfin's NightRules + NightSession). One night at a time.
// Time comes from an injectable clock + timers (tests use fakes); randomness from an injectable RNG.
// Players sit in seats: an HA user's seat is `ha:<HA user id>`, a guest's comes from their link token (later task).
// view(seat) is the only way out: it never shows other players' picks before the bracket, or votes before a result.
import {
  champion as championOf, coin, decide, entries as entriesOf, isBye, matchAt, nextMatch, playable, roundName, seed,
  type At, type Bracket, type Entry, type How,
} from './bracket.js';
import { NO_FILTERS, applyFilters, combine, filmView, fits, type FilmLite, type ThemeFilter } from './filters.js';
import type {
  NightCountdownView, NightEntryView, NightErrorCode, NightFilters, NightPhase, NightPlayerKind, NightView,
} from './protocol.js';
import { NightRules, cleanName, revealMs, type Rng } from './rules.js';
import { ANYTHING, findTheme, genreTheme, type NightTheme } from './themes.js';

export interface Timers {
  set(ms: number, fn: () => void): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set: (ms, fn) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export type NightResult = { ok: true } | { ok: false; code: NightErrorCode };

/** Fired on every phase change (the hub turns it into the HA event `jamfin_addon_movienight`). */
export interface NightPhaseEvent {
  phase: NightPhase;
  jellyfinItemId?: string;
  title?: string;
}

export interface EngineOptions {
  clock?: () => number;
  timers?: Timers;
  rng?: Rng;
  /** Any change: push fresh views. */
  onChange?: () => void;
  onPhase?: (e: NightPhaseEvent) => void;
}

type Stage = 'lobby' | 'bracket' | 'match' | 'reveal' | 'champion';
type CountKind = NightCountdownView['kind'];

interface Player {
  id: string;
  seat: string;
  name: string;
  kind: NightPlayerKind;
}

interface Countdown {
  kind: CountKind;
  endsAt: number;
  ms: number;
  wait: number;
}

interface Night {
  v: number;
  stage: Stage;
  players: Player[];
  /** Players taken out, kept for "picked by" names. */
  former: Map<string, Player>;
  /** Seats the host took out: they can't join again tonight (a guest reloading its link stays out). */
  out: Set<string>;
  host: string | null;
  joins: number;
  picksEach: number;
  theme: NightTheme;
  filters: NightFilters;
  picks: Map<string, FilmLite[]>;
  dropped: Map<string, FilmLite[]>;
  bracket: Bracket<FilmLite> | null;
  current: At | null;
  votes: Map<string, 0 | 1>;
  sudden: boolean;
  tied: boolean;
  last: { at: At; winner: number; loser: number; votes: [number, number]; how: How } | null;
  away: Set<string>;
  seen: Map<string, number>;
  auto: boolean;
  paused: boolean;
  countdown: Countdown | null;
  introUntil: number;
}

const COUNT_MS: Record<CountKind, number> = {
  results: NightRules.RESULTS_MS,
  coin: NightRules.COIN_MS,
  next: NightRules.NEXT_MS,
  open: NightRules.OPEN_MS,
};

const OK: NightResult = { ok: true };
const no = (code: NightErrorCode): NightResult => ({ ok: false, code });

export class NightEngine {
  private night: Night | null = null;
  private timer: unknown = null;
  private sweeper: unknown = null;
  private lastPhase: NightPhase = 'idle';
  private readonly clock: () => number;
  private readonly timers: Timers;
  private readonly rng: Rng;
  /** Tonight's theme list (Anything + genres, later categories); theme ids not listed resolve 'any' / 'genre:<x>'. */
  themes: NightTheme[] = [ANYTHING];

  constructor(private opts: EngineOptions = {}) {
    this.clock = opts.clock ?? Date.now;
    this.timers = opts.timers ?? realTimers;
    this.rng = opts.rng ?? Math.random;
  }

  // ---- reading -------------------------------------------------------------------------------------------------

  get active(): boolean {
    return this.night !== null;
  }

  /** The view version (bumped on every change; -1 without a night): cheap change detection for caches. */
  get version(): number {
    return this.night?.v ?? -1;
  }

  phase(): NightPhase {
    const n = this.night;
    if (!n) return 'idle';
    if (n.stage !== 'match') return n.stage;
    if (n.tied) return 'tie';
    return n.countdown?.kind === 'results' ? 'countdown' : 'match';
  }

  /** The champion film (for "Play on the TV"); null before the end. */
  championFilm(): FilmLite | null {
    const n = this.night;
    const c = n?.bracket ? championOf(n.bracket) : null;
    return n?.bracket && c !== null && n.stage === 'champion' ? n.bracket.entries[c]!.film : null;
  }

  /** The film a seat may see (own picks, or any film from the bracket on); for posters / play. */
  knownFilm(seat: string, id: string): FilmLite | null {
    const n = this.night;
    if (!n) return null;
    if (n.bracket) return n.bracket.entries.find((e) => e.film.id === id)?.film ?? null;
    const p = this.bySeat(seat);
    return (p && n.picks.get(p.id)?.find((f) => f.id === id)) || null;
  }

  isPlayer(seat: string): boolean {
    return this.bySeat(seat) !== null;
  }

  /** What a pick must fit tonight (theme + host filters). */
  effective(): ThemeFilter {
    const n = this.night;
    return n ? combine(n.theme.filter, n.filters) : {};
  }

  // ---- players -------------------------------------------------------------------------------------------------

  /** Joins (HA users open the lobby when no night runs). The same seat again = the same player (rename allowed). */
  join(seat: string, kind: NightPlayerKind, rawName: string): NightResult {
    const name = cleanName(rawName);
    if (!name) return no('name');
    if (!this.night) {
      if (kind !== 'ha') return no('no_night');
      this.open();
    }
    const n = this.night!;
    const mine = this.bySeat(seat);
    if (mine) {
      return this.change(() => {
        if (this.nameTaken(name, mine.id)) return no('name_taken');
        mine.name = name;
        n.seen.set(mine.id, this.clock());
        n.away.delete(mine.id);
        return OK;
      });
    }
    if (n.out.has(seat)) return no('gone');
    if (this.nameTaken(name, null)) return no('name_taken');
    if (n.players.length >= NightRules.MAX_PLAYERS) return no('full');
    if (n.joins >= NightRules.MAX_JOINS) return no('joins');
    return this.change(() => {
      n.joins += 1;
      const p: Player = { id: `p${n.joins}`, seat, name, kind };
      n.players.push(p);
      n.seen.set(p.id, this.clock());
      n.host ??= p.id;
      return OK;
    });
  }

  rename(seat: string, rawName: string): NightResult {
    const p = this.bySeat(seat);
    if (!p) return no(this.night ? 'not_joined' : 'no_night');
    const name = cleanName(rawName);
    if (!name) return no('name');
    if (this.nameTaken(name, p.id)) return no('name_taken');
    return this.change(() => {
      p.name = name;
      return OK;
    });
  }

  leave(seat: string): NightResult {
    const p = this.bySeat(seat);
    if (!p) return no(this.night ? 'not_joined' : 'no_night');
    return this.change(() => this.removePlayer(p.id));
  }

  /** Any request or the page's heartbeat: the player is here (an away player is back at once). */
  heartbeat(seat: string): NightResult {
    const n = this.night;
    const p = this.bySeat(seat);
    if (!n || !p) return no(n ? 'not_joined' : 'no_night');
    n.seen.set(p.id, this.clock());
    if (!n.away.has(p.id)) return OK;
    return this.change(() => {
      n.away.delete(p.id);
      return OK;
    });
  }

  /** Presence check (every SWEEP_MS): quiet AWAY_MS = away; in the lobby, quiet DROP_MS with no picks = dropped. */
  sweep(): void {
    const n = this.night;
    if (!n) return;
    const now = this.clock();
    const quiet = (p: Player) => now - (n.seen.get(p.id) ?? now);
    const away = new Set(n.players.filter((p) => quiet(p) >= NightRules.AWAY_MS).map((p) => p.id));
    const drop = n.stage === 'lobby' ? n.players.filter((p) => quiet(p) >= NightRules.DROP_MS && !(n.picks.get(p.id)?.length)) : [];
    const same = away.size === n.away.size && [...away].every((x) => n.away.has(x));
    if (same && !drop.length) return;
    this.change(() => {
      n.away = away;
      for (const p of drop) this.removePlayer(p.id);
      return OK;
    });
  }

  // ---- picks ---------------------------------------------------------------------------------------------------

  /** A secret pick; `film` must come from the picker's own library lookup. */
  pick(seat: string, film: FilmLite): NightResult {
    return this.asPlayer(seat, (n, p) => {
      if (n.stage !== 'lobby') return no('not_now');
      const mine = n.picks.get(p.id) ?? [];
      if (mine.some((f) => f.id === film.id)) return no('already');
      if (mine.length >= n.picksEach) return no('picks_full');
      if (!fits(this.effective(), film)) return no('unfit');
      n.picks.set(p.id, [...mine, film]);
      n.dropped.delete(p.id);
      return OK;
    });
  }

  unpick(seat: string, filmId: string): NightResult {
    return this.asPlayer(seat, (n, p) => {
      if (n.stage !== 'lobby') return no('not_now');
      const mine = n.picks.get(p.id) ?? [];
      if (!mine.some((f) => f.id === filmId)) return no('not_now');
      n.picks.set(p.id, mine.filter((f) => f.id !== filmId));
      return OK;
    });
  }

  // ---- voting --------------------------------------------------------------------------------------------------

  /** 0 = a, 1 = b; may change until the round ends. */
  vote(seat: string, side: number): NightResult {
    if (side !== 0 && side !== 1) return no('bad_request');
    return this.asPlayer(seat, (n, p) => {
      if (n.stage !== 'match' || n.tied) return no('not_now');
      n.votes.set(p.id, side);
      return OK;
    });
  }

  /** TODO (later task): rate-limited reactions (NightRules.REACT_*), pushed as `night2.reaction`. */
  react(seat: string): NightResult {
    return this.bySeat(seat) ? no('not_now') : no(this.night ? 'not_joined' : 'no_night');
  }

  // ---- host ----------------------------------------------------------------------------------------------------

  start(seat: string): NightResult {
    return this.asHost(seat, (n) => this.startNow(n));
  }

  /** Ends the night for everyone. */
  end(seat: string): NightResult {
    const r = this.asHost(seat, () => OK);
    if (r.ok) this.close();
    return r;
  }

  /** Fires the armed step now; with nothing armed, the step the night waits for (ends a vote early). */
  show(seat: string): NightResult {
    return this.asHost(seat, (n) => {
      const kind = n.countdown?.kind ?? this.wanted(n) ?? (n.stage === 'match' && !n.tied ? 'results' : null);
      if (!kind) return no('not_now');
      n.countdown = null;
      return this.fire(n, kind) ? OK : no('not_now');
    });
  }

  /** Tie: the coin now; during a vote: settle by a coin at once. */
  flip(seat: string): NightResult {
    return this.asHost(seat, (n) => {
      if (n.stage !== 'match') return no('not_now');
      return this.settle(n, coin(this.rng), n.tied ? 'coin' : 'skip') ? OK : no('not_now');
    });
  }

  /** After a tie: vote again (sudden death) instead of the coin. */
  revote(seat: string): NightResult {
    return this.asHost(seat, (n) => {
      if (n.stage !== 'match' || !n.tied) return no('not_now');
      n.tied = false;
      n.sudden = true;
      n.votes.clear();
      return OK;
    });
  }

  pause(seat: string, paused: boolean): NightResult {
    return this.asHost(seat, (n) => {
      n.paused = paused;
      if (paused) n.countdown = null;
      return OK;
    });
  }

  setAuto(seat: string, on: boolean): NightResult {
    return this.asHost(seat, (n) => {
      n.auto = on;
      return OK;
    });
  }

  setTheme(seat: string, themeId: string): NightResult {
    const t = findTheme(this.themes, themeId) ?? (themeId === 'any' ? ANYTHING : themeId.startsWith('genre:') && themeId.length > 6 ? genreTheme(themeId.slice(6)) : null);
    if (!t) return no('bad_request');
    return this.asHost(seat, (n) => {
      if (n.stage !== 'lobby') return no('not_now');
      n.theme = t;
      this.dropUnfit(n, true);
      return OK;
    });
  }

  setFilters(seat: string, partial: Partial<NightFilters>): NightResult {
    return this.asHost(seat, (n) => {
      if (n.stage !== 'lobby') return no('not_now');
      const f = applyFilters(n.filters, partial);
      if (!f) return no('bad_request');
      n.filters = f;
      this.dropUnfit(n, false);
      return OK;
    });
  }

  setPicksEach(seat: string, count: number): NightResult {
    if (!Number.isInteger(count)) return no('bad_request');
    return this.asHost(seat, (n) => {
      if (n.stage !== 'lobby') return no('not_now');
      n.picksEach = Math.min(NightRules.PICKS_MAX, Math.max(NightRules.PICKS_MIN, count));
      for (const [id, l] of n.picks) n.picks.set(id, l.slice(0, n.picksEach));
      return OK;
    });
  }

  handOver(seat: string, playerId: string): NightResult {
    return this.asHost(seat, (n) => {
      if (!n.players.some((p) => p.id === playerId)) return no('bad_request');
      n.host = playerId;
      return OK;
    });
  }

  takeOut(seat: string, playerId: string): NightResult {
    return this.asHost(seat, (n, me) => {
      const p = n.players.find((x) => x.id === playerId);
      if (playerId === me.id || !p) return no('bad_request');
      n.out.add(p.seat);
      return this.removePlayer(playerId);
    });
  }

  /** Fires the armed countdown once it has run out (the timer calls this). True = something fired. */
  due(): boolean {
    const n = this.night;
    const c = n?.countdown;
    if (!n || !c || this.clock() < c.endsAt) return false;
    let fired = false;
    this.change(() => {
      n.countdown = null;
      fired = this.fire(n, c.kind);
      return OK;
    });
    return fired;
  }

  /** Drops the night (no event to clients beyond the idle view). */
  close(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    if (this.sweeper !== null) this.timers.clear(this.sweeper);
    this.timer = this.sweeper = null;
    this.night = null;
    this.emit();
  }

  // ---- the view ------------------------------------------------------------------------------------------------

  view(seat: string | null): NightView {
    const n = this.night;
    const now = this.clock();
    if (!n) {
      return {
        v: 0, phase: 'idle', me: null, players: [], maxPlayers: NightRules.MAX_PLAYERS, picksEach: NightRules.PICKS_DEFAULT,
        theme: themeView(ANYTHING), filters: { ...NO_FILTERS }, auto: true, paused: false, canStart: false, entries: [],
        bracket: null, match: null, last: null, countdown: null, introMs: 0, champion: null,
      };
    }
    const me = seat ? this.bySeat(seat) : null;
    const b = n.bracket;
    const nameOf = (id: string) => n.players.find((p) => p.id === id)?.name ?? n.former.get(id)?.name ?? '';
    const entry = (e: Entry<FilmLite>): NightEntryView => ({ film: filmView(e.film), pickedBy: e.by.map((id) => ({ id, name: nameOf(id) })) });
    const filmId = (i: number | null) => (b && i !== null ? b.entries[i]!.film.id : null);
    const voters = this.voters(n);
    let match: NightView['match'] = null;
    if (b && n.current && n.stage !== 'lobby' && n.stage !== 'champion') {
      const m = matchAt(b, n.current);
      const order = playable(b);
      match = {
        round: roundName(b, n.current[0]),
        no: order.findIndex(([r, i]) => r === n.current![0] && i === n.current![1]) + 1,
        of: order.length,
        a: filmId(m.a) ?? '',
        b: filmId(m.b) ?? '',
        voters: voters.length,
        voted: voters.filter((p) => n.votes.has(p.id)).length,
        sudden: n.sudden,
      };
    }
    const c = n.countdown;
    const champ = b ? championOf(b) : null;
    return {
      v: n.v,
      phase: this.phase(),
      me: me
        ? {
            id: me.id, name: me.name, kind: me.kind, host: n.host === me.id,
            picks: (n.picks.get(me.id) ?? []).map(filmView),
            dropped: (n.dropped.get(me.id) ?? []).map(filmView),
            vote: n.stage === 'match' ? (n.votes.get(me.id) ?? null) : null,
          }
        : null,
      players: n.players.map((p) => {
        const count = n.picks.get(p.id)?.length ?? 0;
        return {
          id: p.id, name: p.name, kind: p.kind, host: n.host === p.id, away: n.away.has(p.id), picks: count,
          ready: count >= n.picksEach, voted: n.stage === 'match' && n.votes.has(p.id),
        };
      }),
      maxPlayers: NightRules.MAX_PLAYERS,
      picksEach: n.picksEach,
      theme: themeView(n.theme),
      filters: { ...n.filters, genresIn: [...n.filters.genresIn], genresOut: [...n.filters.genresOut] },
      auto: n.auto,
      paused: n.paused,
      canStart: Boolean(me && n.host === me.id && this.canStart(n)),
      entries: b ? b.entries.map(entry) : [],
      bracket: b
        ? b.rounds.map((ms, r) => ({ name: roundName(b, r), matches: ms.map((m) => ({ a: filmId(m.a), b: filmId(m.b), winner: filmId(m.winner) })) }))
        : null,
      match,
      last: b && n.last
        ? { winner: filmId(n.last.winner)!, loser: filmId(n.last.loser)!, votes: n.last.votes, how: n.last.how }
        : null,
      countdown: c ? { kind: c.kind, leftMs: Math.max(0, c.endsAt - now), ms: c.ms, waitMs: Math.max(0, c.endsAt - c.ms - now) } : null,
      introMs: n.stage === 'bracket' ? Math.max(0, n.introUntil - now) : 0,
      champion: b && champ !== null && n.stage === 'champion' ? entry(b.entries[champ]!) : null,
    };
  }

  // ---- internals -----------------------------------------------------------------------------------------------

  private open() {
    this.night = {
      v: 0, stage: 'lobby', players: [], former: new Map(), out: new Set(), host: null, joins: 0, picksEach: NightRules.PICKS_DEFAULT,
      theme: ANYTHING, filters: { ...NO_FILTERS }, picks: new Map(), dropped: new Map(), bracket: null, current: null,
      votes: new Map(), sudden: false, tied: false, last: null, away: new Set(), seen: new Map(), auto: true, paused: false,
      countdown: null, introUntil: 0,
    };
    const loop = () => {
      this.sweeper = this.timers.set(NightRules.SWEEP_MS, () => {
        if (!this.night) return;
        this.sweep();
        if (this.night) loop();
      });
    };
    loop();
  }

  private bySeat(seat: string): Player | null {
    return this.night?.players.find((p) => p.seat === seat) ?? null;
  }

  private nameTaken(name: string, except: string | null) {
    const k = name.toLowerCase();
    return this.night!.players.some((p) => p.id !== except && p.name.toLowerCase() === k);
  }

  private asPlayer(seat: string, f: (n: Night, p: Player) => NightResult): NightResult {
    const n = this.night;
    if (!n) return no('no_night');
    const p = this.bySeat(seat);
    if (!p) return no('not_joined');
    n.seen.set(p.id, this.clock());
    if (n.away.has(p.id)) this.change(() => (n.away.delete(p.id), OK));
    return this.change(() => f(n, p));
  }

  private asHost(seat: string, f: (n: Night, p: Player) => NightResult): NightResult {
    return this.asPlayer(seat, (n, p) => (n.host === p.id ? f(n, p) : no('host_only')));
  }

  private voters(n: Night): Player[] {
    return n.players.filter((p) => !n.away.has(p.id) || n.votes.has(p.id));
  }

  private allVoted(n: Night) {
    const v = this.voters(n);
    return v.length > 0 && v.every((p) => n.votes.has(p.id));
  }

  private tally(n: Night): [number, number] {
    let a = 0;
    let b = 0;
    for (const s of n.votes.values()) {
      if (s === 0) a++;
      else b++;
    }
    return [a, b];
  }

  private entries(n: Night): Entry<FilmLite>[] {
    return entriesOf(n.picks, n.players.map((p) => p.id));
  }

  private canStart(n: Night) {
    return n.stage === 'lobby' && this.entries(n).length >= 2;
  }

  /** Everyone present (at least one player, as Jamfin v3) has all their picks. */
  private allPicked(n: Night) {
    const here = n.players.filter((p) => !n.away.has(p.id));
    return this.canStart(n) && here.length >= 1 && here.every((p) => (n.picks.get(p.id)?.length ?? 0) >= n.picksEach);
  }

  private startNow(n: Night): NightResult {
    if (!this.canStart(n)) return no('not_now');
    const es = this.entries(n);
    n.bracket = seed(es, this.rng);
    n.stage = 'bracket';
    n.current = nextMatch(n.bracket);
    n.votes.clear();
    n.sudden = n.tied = false;
    n.last = null;
    n.dropped.clear();
    n.introUntil = this.clock() + revealMs(es.length);
    return OK;
  }

  private dropUnfit(n: Night, always: boolean) {
    const eff = combine(n.theme.filter, n.filters);
    const dropped = new Map<string, FilmLite[]>();
    for (const [id, l] of n.picks) {
      const out = l.filter((f) => !fits(eff, f));
      if (out.length) dropped.set(id, out);
      n.picks.set(id, l.filter((f) => fits(eff, f)));
    }
    if (always || dropped.size) n.dropped = dropped;
  }

  private removePlayer(id: string): NightResult {
    const n = this.night!;
    const p = n.players.find((x) => x.id === id);
    if (!p) return no('bad_request');
    n.players = n.players.filter((x) => x.id !== id);
    if (n.stage === 'lobby') n.picks.delete(id);
    n.dropped.delete(id);
    n.votes.delete(id);
    n.away.delete(id);
    n.seen.delete(id);
    n.former.set(id, p);
    if (n.host === id) n.host = (n.players.find((x) => !n.away.has(x.id)) ?? n.players[0])?.id ?? null;
    return OK;
  }

  private wanted(n: Night): CountKind | null {
    switch (n.stage) {
      case 'match': return n.tied ? 'coin' : this.allVoted(n) ? 'results' : null;
      case 'reveal': return 'next';
      case 'bracket': return n.bracket && nextMatch(n.bracket) ? 'open' : null;
      default: return null;
    }
  }

  private fire(n: Night, kind: CountKind): boolean {
    switch (kind) {
      case 'results': {
        if (n.stage !== 'match' || n.tied) return false;
        const [a, b] = this.tally(n);
        if (a === b) {
          n.tied = true;
          return true;
        }
        return this.settle(n, a > b ? 0 : 1, 'votes');
      }
      case 'coin':
        return n.stage === 'match' && this.settle(n, coin(this.rng), 'coin');
      case 'next': {
        if (n.stage !== 'reveal' || !n.bracket) return false;
        if (championOf(n.bracket) !== null) {
          n.stage = 'champion';
          n.current = null;
        } else {
          n.stage = 'bracket';
          n.current = nextMatch(n.bracket);
          n.sudden = n.tied = false;
        }
        n.votes.clear();
        return true;
      }
      case 'open': {
        const at = n.bracket && n.stage === 'bracket' ? nextMatch(n.bracket) : null;
        if (!at) return false;
        n.stage = 'match';
        n.current = at;
        n.votes.clear();
        n.sudden = n.tied = false;
        n.introUntil = 0;
        return true;
      }
    }
  }

  private settle(n: Night, side: 0 | 1, how: How): boolean {
    const b = n.bracket;
    const at = n.current;
    if (!b || !at) return false;
    const m = matchAt(b, at);
    if (isBye(m)) return false;
    const w = side === 0 ? m.a : m.b;
    const l = side === 0 ? m.b : m.a;
    if (w === null || l === null) return false;
    const votes = this.tally(n);
    n.bracket = decide(b, at, w, votes, how);
    n.last = { at, winner: w, loser: l, votes, how };
    n.stage = 'reveal';
    n.tied = false;
    return true;
  }

  private stepKey(n: Night | null) {
    return n ? `${n.stage}|${n.current?.join(',') ?? ''}|${n.sudden}|${n.tied}` : 'idle';
  }

  /** Runs `f`; on success: auto start, countdown (re)arming, version bump, timers, change + phase events. */
  private change(f: () => NightResult): NightResult {
    const n = this.night;
    if (!n) return no('no_night');
    const step = this.stepKey(n);
    const votes = n.votes.size;
    const r = f();
    if (!r.ok) return r;
    if (this.night !== n) return r;
    if (!n.players.length) {
      this.close();
      return r;
    }
    if (n.auto && n.stage === 'lobby' && this.allPicked(n)) this.startNow(n);
    this.arm(n, step, votes);
    n.v += 1;
    this.schedule(n);
    this.emit();
    return r;
  }

  private arm(n: Night, step: string, votesBefore: number) {
    const now = this.clock();
    const newStep = step !== this.stepKey(n);
    let c = newStep || !n.auto || n.paused ? null : n.countdown;
    if (c) {
      const still = c.kind === 'results'
        ? n.stage === 'match' && !n.tied && n.votes.size > 0 && n.votes.size >= votesBefore
        : this.wanted(n) === c.kind;
      if (!still) c = null;
    }
    if (!c && n.auto && !n.paused) {
      const k = this.wanted(n);
      if (k) {
        const ms = COUNT_MS[k];
        const wait = Math.max(0, n.stage === 'bracket' ? n.introUntil - now : 0);
        c = { kind: k, endsAt: now + wait + ms, ms, wait };
      }
    }
    n.countdown = c;
  }

  private schedule(n: Night) {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    const c = n.countdown;
    if (c) this.timer = this.timers.set(Math.max(0, c.endsAt - this.clock()), () => { this.timer = null; this.due(); });
  }

  private emit() {
    this.opts.onChange?.();
    const p = this.phase();
    if (p === this.lastPhase) return;
    this.lastPhase = p;
    const champ = p === 'champion' ? this.championFilm() : null;
    this.opts.onPhase?.(champ ? { phase: p, jellyfinItemId: champ.id, title: champ.title } : { phase: p });
  }
}

function themeView(t: NightTheme) {
  return { id: t.id, name: t.name, kind: t.kind, group: t.group };
}
