// Movie night: the browser-facing state (from sensor.<tv>_movie_night, WITHOUT the join URL) and the commands
// night.start (as the host's Jellyfin profile), night.control (admins or the host only), night.trailer and
// night.join. The join URL holds the night's secret token: it only leaves the server in the reply to the browser
// that asked (night.join) and is never broadcast, logged or stored.
import { createHash } from 'node:crypto';
import type { HaState } from './ha-types.js';
import { featuresOf, isObj, joinUrlOf, num, str, UNAVAILABLE, entityState } from './jamfin.js';
import type { Store } from './store.js';
import { mapJamfinError, posterUrl, profileFor, TvCommandError, type CallService, type CommandContext } from './tv.js';
import type { NightFilm, NightJoin, NightMatchup, NightPlayer, NightState } from './tv-protocol.js';

export const NIGHT_COMMANDS = ['reveal', 'show_now', 'flip_now', 'revote', 'pause', 'resume', 'end'] as const;
export const NIGHT_RATINGS = ['any', 'G', 'PG', 'PG-13', 'R', 'NC-17'];

/** Player colours for household members joining from their panel (house palette, readable on dark and light). */
export const PLAYER_COLOURS = ['#e4572e', '#f3a712', '#29bf12', '#00a5cf', '#7b5ea7', '#e84393', '#16a085', '#d35400', '#2e86de', '#c0392b'];

/** A stable colour per HA user id. */
export function colourFor(haUserId: string): string {
  const h = createHash('sha256').update(haUserId).digest();
  return PLAYER_COLOURS[h.readUInt32BE(0) % PLAYER_COLOURS.length]!;
}

function film(v: unknown): NightFilm | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  return { id, title: str(v.title), year: num(v.year), poster: posterUrl(id) };
}

function players(v: unknown): NightPlayer[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).flatMap((p) => {
    const name = str(p.name);
    if (!name) return [];
    return [{ name, emoji: str(p.emoji), colour: str(p.colour), picked: num(p.picked) ?? 0, of: num(p.of) ?? 0, away: p.away === true, host: p.host === true }];
  });
}

function matchup(v: unknown): NightMatchup | null {
  if (!isObj(v)) return null;
  return {
    a: film(v.a),
    b: film(v.b),
    voted: Array.isArray(v.voted) ? v.voted.filter((x): x is string => typeof x === 'string') : [],
    winner: v.winner === 'a' || v.winner === 'b' ? v.winner : null,
    votesA: num(v.votes_a),
    votesB: num(v.votes_b),
    coinFlip: typeof v.coin_flip === 'boolean' ? v.coin_flip : null,
  };
}

/** The normalised night (join URL left out: only `joinable` says one exists). */
export function nightState(s: HaState | undefined): NightState {
  const a = s && !UNAVAILABLE.has(s.state) ? s.attributes : {};
  const phase = s && !UNAVAILABLE.has(s.state) ? s.state : 'idle';
  const themes = Array.isArray(a.themes) ? a.themes.filter((t): t is string => typeof t === 'string') : [];
  const ends = str(a.countdown_ends_at);
  const hasRound = a.round != null || a.round_name != null || a.match != null;
  return {
    phase,
    joinable: phase !== 'idle' && typeof a.join_url === 'string' && a.join_url.length > 0,
    countdown: ends ? { kind: str(a.countdown_kind), endsAt: ends } : null,
    theme: str(a.theme),
    themes,
    picksPerPlayer: num(a.picks_per_player),
    autoAdvance: typeof a.auto_advance === 'boolean' ? a.auto_advance : null,
    host: str(a.host),
    round: hasRound ? { number: num(a.round), name: str(a.round_name), match: num(a.match), matches: num(a.matches_in_round) } : null,
    players: players(a.players),
    matchup: matchup(a.matchup),
    champion: film(a.champion),
  };
}

type Msg = Record<string, unknown>;
const bad = (message: string) => new TvCommandError('bad_request', message);

export interface NightDeps {
  store: Store;
  callService: CallService;
  isAdmin(haUserId: string): Promise<boolean>;
  displayName(haUserId: string): Promise<string>;
}

export class MovieNight {
  /** TV id → HA user id of the host who opened the current night here (memory only). */
  private hosts = new Map<string, string>();

  constructor(private deps: NightDeps) {}

  /** Handles a `night.*` message; resolves with the result data. */
  async handle(type: string, msg: Msg, ctx: CommandContext): Promise<unknown> {
    const { tv } = ctx;
    const call = (service: string, data: Record<string, unknown>) =>
      this.deps.callService('jamfin', service, { config_entry_id: tv.configEntryId, ...data }).catch((err: unknown) => mapJamfinError(err, tv));
    switch (type) {
      case 'night.start': {
        const data = this.startArgs(msg, ctx);
        await call('start_movie_night', data);
        this.hosts.set(tv.id, ctx.user.id);
        return undefined;
      }
      case 'night.control': {
        const command = msg.command;
        if (typeof command !== 'string' || !(NIGHT_COMMANDS as readonly string[]).includes(command)) throw bad(`command must be one of ${NIGHT_COMMANDS.join(', ')}`);
        if (!(await this.mayControl(ctx))) throw new TvCommandError('forbidden', 'Only the host or an admin can run the movie night.');
        await call('movienight_control', { command });
        if (command === 'end') this.hosts.delete(tv.id);
        return undefined;
      }
      case 'night.trailer': {
        if (msg.side !== 'a' && msg.side !== 'b') throw bad('side must be a or b');
        await call('movienight_trailer', { side: msg.side });
        return undefined;
      }
      case 'night.join': {
        const joinUrl = nightState(entityState(tv, ctx.states, 'sensor.movie_night')).phase === 'idle' ? null : joinUrlOf(tv, ctx.states);
        if (!joinUrl) throw new TvCommandError('no_lobby', 'No movie night is open to join.');
        const reply: NightJoin = { joinUrl, name: await this.deps.displayName(ctx.user.id), colour: colourFor(ctx.user.id) };
        return reply;
      }
      default:
        throw bad(`unknown command ${type}`);
    }
  }

  private startArgs(msg: Msg, ctx: CommandContext): Record<string, unknown> {
    const { tv, states } = ctx;
    const data: Record<string, unknown> = {};
    const night = nightState(entityState(tv, states, 'sensor.movie_night'));
    if (msg.theme !== undefined && msg.theme !== null) {
      if (typeof msg.theme !== 'string' || !msg.theme.trim() || msg.theme.length > 80) throw bad('theme must be a theme name');
      if (night.themes.length && !night.themes.includes(msg.theme)) throw bad('theme must be one of the TV\'s themes');
      data.theme = msg.theme;
    }
    const picks = msg.picksPerPlayer;
    if (picks !== undefined) {
      if (typeof picks !== 'number' || !Number.isInteger(picks) || picks < 1 || picks > 5) throw bad('picksPerPlayer must be 1–5');
      data.picks_per_player = picks;
    }
    if (msg.maxRating !== undefined && msg.maxRating !== null) {
      if (typeof msg.maxRating !== 'string' || !NIGHT_RATINGS.includes(msg.maxRating)) throw bad(`maxRating must be one of ${NIGHT_RATINGS.join(', ')}`);
      data.max_rating = msg.maxRating;
    }
    if (msg.maxMinutes !== undefined && msg.maxMinutes !== null) {
      const m = msg.maxMinutes;
      if (typeof m !== 'number' || !Number.isInteger(m) || !(m === 0 || (m >= 30 && m <= 600))) throw bad('maxMinutes must be 0 (any) or 30–600');
      data.max_minutes = m;
    }
    if (msg.unwatchedOnly !== undefined) {
      if (typeof msg.unwatchedOnly !== 'boolean') throw bad('unwatchedOnly must be a boolean');
      data.unwatched_only = msg.unwatchedOnly;
    }
    if (featuresOf(tv, states).v14) {
      const profile = profileFor(this.deps.store, ctx.user.id);
      if (profile) data.profile = profile;
    }
    return data;
  }

  /** Admins always; otherwise the HA user who opened this night (or, after a restart, whose profile hosts it). */
  private async mayControl(ctx: CommandContext): Promise<boolean> {
    const { tv, states, user } = ctx;
    const night = nightState(entityState(tv, states, 'sensor.movie_night'));
    if (night.phase === 'idle') this.hosts.delete(tv.id);
    if (this.hosts.get(tv.id) === user.id) return true;
    if (await this.deps.isAdmin(user.id).catch(() => false)) return true;
    if (this.hosts.has(tv.id)) return false;
    const name = this.deps.store.account(user.id)?.jellyfinName;
    return Boolean(name && night.host && night.host === name);
  }
}
