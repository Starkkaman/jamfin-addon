// A fake GuestGameBridge for the guest listener's tests and the guest page UI smoke (test/ui/guest-stack.ts): a tiny
// in-memory night with invented "Demo Library" films. The test drives phases with lobby() / match() / champion().
import type { GuestArt, GuestClientMessage, GuestGameBridge, GuestJoinResult, GuestSeat, GuestSendResult } from '../src/guest/bridge.js';
import type { NightFilmView, NightPhase, NightView } from '../src/night/protocol.js';

export const DEMO_FILMS: NightFilmView[] = [
  ['demo-lantern', 'The Lantern Keeper', 2011, 104, 'PG'],
  ['demo-harbour', 'Harbour of Small Lights', 2016, 97, 'PG'],
  ['demo-glass', 'Glass Orchard', 2003, 121, 'PG-13'],
  ['demo-comet', 'Comet Over Millbrook', 1998, 88, 'G'],
  ['demo-ferry', 'Last Ferry to Ostrand', 2020, 112, 'PG-13'],
  ['demo-vault', 'The Velvet Vault', 2008, 109, 'R'],
].map(([id, title, year, runtimeMin, officialRating]) => ({
  id: id as string,
  title: title as string,
  year: year as number,
  runtimeMin: runtimeMin as number,
  officialRating: officialRating as string,
  communityScore: 7,
  genres: ['Drama'],
  overview: 'An invented film from the Demo Library.',
}));

/** A film outside tonight's theme (the art proxy must refuse it). */
export const OFF_THEME_ID = 'demo-elsewhere';

/** 1×1 PNG. */
export const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf00000301010018dd8db40000000049454e44ae426082', 'hex');

interface FakePlayer {
  id: string;
  name: string;
  seatToken: string;
  picks: string[];
  vote: 0 | 1 | null;
}

export class FakeBridge implements GuestGameBridge {
  phase: NightPhase = 'lobby';
  maxPlayers = 12;
  picksEach = 2;
  players: FakePlayer[] = [];
  joins = 0;
  sent: { seat: GuestSeat; msg: GuestClientMessage }[] = [];
  artRequests: string[] = [];
  artWidths: (number | undefined)[] = [];
  /** The matchup on screen: [a, b] film ids. */
  pair: [string, string] = ['demo-lantern', 'demo-glass'];
  winner: string | null = null;
  private subs = new Map<string, Set<(v: NightView) => void>>();
  private v = 0;
  /** Seats the host took out: they can't come back tonight. */
  private out = new Set<string>();

  async join(name: string, seatToken: string): Promise<GuestJoinResult> {
    const known = this.players.find((p) => p.seatToken === seatToken);
    if (known) return { ok: true, seat: { playerId: known.id, name: known.name } };
    if (this.out.has(seatToken)) return { ok: false, code: 'gone' };
    if (this.phase !== 'lobby') return { ok: false, code: 'not_now' };
    if (this.players.length >= this.maxPlayers) return { ok: false, code: 'full' };
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return { ok: false, code: 'name_taken' };
    this.joins++;
    const p: FakePlayer = { id: `p${this.joins}`, name, seatToken, picks: [], vote: null };
    this.players.push(p);
    this.push();
    return { ok: true, seat: { playerId: p.id, name } };
  }

  async send(seat: GuestSeat, msg: GuestClientMessage): Promise<GuestSendResult> {
    this.sent.push({ seat, msg });
    const p = this.players.find((x) => x.id === seat.playerId);
    if (!p) return { ok: false, code: 'gone' };
    switch (msg.type) {
      case 'night2.pick':
        if (this.phase !== 'lobby') return { ok: false, code: 'not_now' };
        if (p.picks.length >= this.picksEach) return { ok: false, code: 'picks_full' };
        if (p.picks.includes(msg.filmId)) return { ok: false, code: 'already' };
        p.picks.push(msg.filmId);
        break;
      case 'night2.unpick':
        p.picks = p.picks.filter((id) => id !== msg.filmId);
        break;
      case 'night2.vote':
        if (this.phase !== 'match') return { ok: false, code: 'not_now' };
        p.vote = msg.side;
        break;
      case 'night2.leave':
        this.players = this.players.filter((x) => x !== p);
        break;
      case 'night2.rename':
        p.name = msg.name;
        break;
      default:
        return { ok: true };
    }
    this.push();
    return { ok: true };
  }

  onView(seat: GuestSeat, cb: (view: NightView) => void): () => void {
    let set = this.subs.get(seat.playerId);
    if (!set) this.subs.set(seat.playerId, (set = new Set()));
    set.add(cb);
    cb(this.viewFor(seat.playerId));
    return () => set.delete(cb);
  }

  subscribers(): number {
    return [...this.subs.values()].reduce((n, s) => n + s.size, 0);
  }

  async filmsTonight(): Promise<NightFilmView[]> {
    return DEMO_FILMS;
  }

  async artFor(id: string, width?: number): Promise<GuestArt | null> {
    this.artRequests.push(id);
    this.artWidths.push(width);
    return { body: PNG, contentType: 'image/png' };
  }

  // ---------- test controls ----------
  match(a = 'demo-lantern', b = 'demo-glass') {
    this.pair = [a, b];
    this.phase = 'match';
    this.winner = null;
    for (const p of this.players) p.vote = null;
    this.push();
  }

  champion(id = 'demo-lantern') {
    this.phase = 'champion';
    this.winner = id;
    this.push();
  }

  /** The host takes a player out (the engine's takeOut). */
  takeOut(name: string) {
    const p = this.players.find((x) => x.name === name);
    if (!p) return;
    this.out.add(p.seatToken);
    this.players = this.players.filter((x) => x !== p);
    this.push();
  }

  end() {
    this.phase = 'idle';
    this.push();
  }

  push() {
    this.v++;
    for (const [id, set] of this.subs) for (const cb of set) cb(this.viewFor(id));
  }

  film(id: string): NightFilmView {
    return DEMO_FILMS.find((f) => f.id === id) ?? DEMO_FILMS[0]!;
  }

  viewFor(playerId: string): NightView {
    const me = this.players.find((p) => p.id === playerId) ?? null;
    const entries = this.phase === 'lobby' ? [] : [...new Set(this.players.flatMap((p) => p.picks))].map((id) => ({
      film: this.film(id),
      pickedBy: this.players.filter((p) => p.picks.includes(id)).map((p) => ({ id: p.id, name: p.name })),
    }));
    const inMatch = this.phase === 'match';
    return {
      v: this.v,
      phase: this.phase,
      me: me
        ? { id: me.id, name: me.name, kind: 'guest', host: false, picks: me.picks.map((id) => this.film(id)), dropped: [], vote: me.vote }
        : null,
      players: this.players.map((p, i) => ({
        id: p.id,
        name: p.name,
        kind: 'guest',
        host: i === 0,
        away: false,
        picks: p.picks.length,
        ready: p.picks.length >= this.picksEach,
        voted: inMatch && p.vote !== null,
      })),
      maxPlayers: this.maxPlayers,
      picksEach: this.picksEach,
      theme: { id: 'any', name: 'Anything', kind: 'any', group: null },
      filters: { maxRating: null, unratedOk: true, fromYear: null, toYear: null, maxMinutes: null, unwatchedOnly: false, minScore: null, genresIn: [], genresOut: [] },
      auto: true,
      paused: false,
      canStart: false,
      entries,
      bracket: null,
      match: inMatch
        ? { round: 'Final', no: 1, of: 1, a: this.pair[0], b: this.pair[1], voters: this.players.length, voted: this.players.filter((p) => p.vote !== null).length, sudden: false }
        : null,
      last: null,
      countdown: null,
      introMs: 0,
      champion: this.phase === 'champion' && this.winner ? { film: this.film(this.winner), pickedBy: [] } : null,
    };
  }
}
