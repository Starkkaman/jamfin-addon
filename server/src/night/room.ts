// The night engine as the hub sees it: night2.* commands from HA users (seat `ha:<HA user id>`), films from each
// viewer's own Jellyfin account (films fitting tonight's theme + filters), per-viewer views, and the HA event
// `jamfin_addon_movienight` {phase, jellyfin_item_id?, title?} on every phase change. Guests come in a later task.
import type { JellyfinSession, JfItem } from '../jellyfin.js';
import { log } from '../log.js';
import { NightEngine, type EngineOptions, type NightResult } from './engine.js';
import { filmView, fits, type FilmLite } from './filters.js';
import type { NightErrorCode, NightFilmsReply, NightFilters, NightThemesReply, NightView } from './protocol.js';
import { themeList } from './themes.js';

export const NIGHT_EVENT = 'jamfin_addon_movienight';

/** A viewer's Jellyfin access (Library.context): throws when the HA user has no linked (or guest) account. */
export interface NightAccess {
  session: JellyfinSession;
  userId: string;
}

export interface NightRoomDeps {
  access(haUserId: string, deviceName: string): NightAccess;
  fireEvent?(eventType: string, data: Record<string, unknown>): Promise<unknown>;
  /** Views changed: push them. */
  push(): void;
  engine?: Pick<EngineOptions, 'clock' | 'timers' | 'rng'>;
  /** Film list cache per Jellyfin user (default 60 s). */
  filmsTtlMs?: number;
  now?: () => number;
}

export interface NightViewer {
  /** HA user id. */
  id: string;
  /** HA display name (default player name, Jellyfin device name). */
  name: string;
}

export type NightReply = { ok: true; data?: unknown } | { ok: false; code: NightErrorCode | 'error'; error: string };

const MESSAGES: Record<NightErrorCode, string> = {
  no_night: 'No movie night is running.',
  not_joined: 'Join the movie night first.',
  full: 'The room is full: movie night takes 12 players.',
  joins: 'Too many joins tonight.',
  name: 'Type a name (up to 20 letters).',
  name_taken: 'Someone here already has that name.',
  gone: 'The host took you out of the game.',
  not_now: "That can't be done right now.",
  host_only: 'Only the host can do that.',
  picks_full: 'You have picked all your films. Take one back to pick another.',
  already: 'You already picked that one.',
  unfit: "That film doesn't fit tonight's theme and filters.",
  unknown_film: "That film isn't in your library.",
  rate_limited: 'Slow down a little.',
  not_linked: 'Link your Jellyfin account first.',
  bad_request: 'Bad request.',
};

const FILM_FIELDS = ['ProductionYear', 'OfficialRating', 'CommunityRating', 'RunTimeTicks', 'Genres', 'Tags', 'Overview', 'SortName'];
const MAX_FILMS = 5000;
const PAGE_MAX = 100;
const PAGE_DEFAULT = 60;

export function filmOf(it: JfItem): FilmLite {
  const ticks = typeof it.RunTimeTicks === 'number' ? it.RunTimeTicks : null;
  return {
    id: it.Id,
    title: it.Name,
    year: typeof it.ProductionYear === 'number' ? it.ProductionYear : null,
    runtimeMin: ticks ? Math.round(ticks / 600_000_000) : null,
    officialRating: it.OfficialRating ?? null,
    communityScore: typeof it.CommunityRating === 'number' ? it.CommunityRating : null,
    genres: Array.isArray(it.Genres) ? it.Genres : [],
    tags: Array.isArray(it.Tags) ? it.Tags : [],
    played: it.UserData?.Played === true,
    overview: it.Overview ?? null,
  };
}

const reply = (r: NightResult, data?: unknown): NightReply =>
  r.ok ? (data === undefined ? { ok: true } : { ok: true, data }) : { ok: false, code: r.code, error: MESSAGES[r.code] };
const fail = (code: NightErrorCode): NightReply => ({ ok: false, code, error: MESSAGES[code] });
const str = (v: unknown) => (typeof v === 'string' ? v : null);

export const seatOf = (haUserId: string) => `ha:${haUserId}`;

export class NightRoom {
  readonly engine: NightEngine;
  private films = new Map<string, { at: number; list: Promise<FilmLite[]>; refreshing?: boolean }>();
  private now: () => number;

  constructor(private deps: NightRoomDeps) {
    this.now = deps.now ?? Date.now;
    this.engine = new NightEngine({
      ...deps.engine,
      onChange: () => deps.push(),
      onPhase: (e) => {
        const data: Record<string, unknown> = { phase: e.phase };
        if (e.jellyfinItemId) data.jellyfin_item_id = e.jellyfinItemId;
        if (e.title) data.title = e.title;
        void deps.fireEvent?.(NIGHT_EVENT, data).catch((err: Error) => log.warn(`${NIGHT_EVENT} not fired: ${err.message}`));
      },
    });
  }

  view(haUserId: string): NightView {
    return this.engine.view(seatOf(haUserId));
  }

  close() {
    this.engine.close();
  }

  /** The viewer's films (cached per Jellyfin user). Past the TTL the cached list still answers at once while one
   *  refresh runs behind it: a ~900-film list takes seconds on a small server, and a pick or a film page must not
   *  wait for it (0.2.1). `fresh` waits for a new list (a film the cached list doesn't know). */
  private filmsOf(v: NightViewer, fresh = false): Promise<FilmLite[]> {
    const acc = this.deps.access(v.id, v.name);
    const hit = this.films.get(acc.userId);
    if (hit && !fresh) {
      if (this.now() - hit.at >= (this.deps.filmsTtlMs ?? 60_000) && !hit.refreshing) {
        hit.refreshing = true;
        this.fetchFilms(acc).then(
          (list) => this.films.get(acc.userId) === hit && this.films.set(acc.userId, { at: this.now(), list: Promise.resolve(list) }),
          (err: Error) => {
            hit.refreshing = false;
            log.warn(`night films refresh failed: ${err.message}`);
          },
        );
      }
      return hit.list;
    }
    const list = this.fetchFilms(acc);
    const entry = { at: this.now(), list };
    this.films.set(acc.userId, entry);
    list.catch(() => this.films.get(acc.userId) === entry && this.films.delete(acc.userId));
    return list;
  }

  private fetchFilms(acc: NightAccess): Promise<FilmLite[]> {
    return acc.session
      .items(acc.userId, { includeItemTypes: ['Movie'], recursive: true, sortBy: ['SortName'], sortOrder: 'Ascending', fields: FILM_FIELDS, limit: MAX_FILMS })
      .then((r) => (r.Items ?? []).map(filmOf));
  }

  /** Fetch the viewer's film list now (in the lobby), so the film browser opens without waiting for Jellyfin. */
  private warm(v: NightViewer) {
    try {
      this.filmsOf(v).catch(() => undefined);
    } catch {
      // not linked: the browser says so when it asks
    }
  }

  private async lookup(v: NightViewer, id: string): Promise<FilmLite | null> {
    const find = (l: FilmLite[]) => l.find((f) => f.id === id) ?? null;
    return find(await this.filmsOf(v)) ?? find(await this.filmsOf(v, true));
  }

  async command(v: NightViewer, msg: Record<string, unknown>): Promise<NightReply> {
    const e = this.engine;
    const seat = seatOf(v.id);
    try {
      switch (msg.type) {
        case 'night2.view':
          return { ok: true, data: this.view(v.id) };
        case 'night2.join': {
          const r = reply(e.join(seat, 'ha', str(msg.name)?.trim() ? str(msg.name)! : v.name));
          if (r.ok) this.warm(v);
          return r;
        }
        case 'night2.leave':
          return reply(e.leave(seat));
        case 'night2.rename':
          return reply(e.rename(seat, str(msg.name) ?? ''));
        case 'night2.heartbeat':
          return reply(e.heartbeat(seat));
        case 'night2.themes': {
          const genres = [...new Set((await this.filmsOf(v)).flatMap((f) => f.genres))];
          const data: NightThemesReply = { themes: themeList(genres).map(({ id, name, kind, group }) => ({ id, name, kind, group })) };
          return { ok: true, data };
        }
        case 'night2.films': {
          const q = (str(msg.query) ?? '').trim().toLowerCase().slice(0, 100);
          const start = Number.isInteger(msg.start) && (msg.start as number) >= 0 ? (msg.start as number) : 0;
          const limit = Number.isInteger(msg.limit) && (msg.limit as number) > 0 ? Math.min(msg.limit as number, PAGE_MAX) : PAGE_DEFAULT;
          const eff = e.effective();
          const all = (await this.filmsOf(v)).filter((f) => fits(eff, f) && (!q || f.title.toLowerCase().includes(q)));
          const data: NightFilmsReply = { films: all.slice(start, start + limit).map(filmView), start, total: all.length };
          return { ok: true, data };
        }
        case 'night2.pick': {
          const id = str(msg.filmId);
          if (!id) return fail('bad_request');
          if (!e.active) return fail('no_night');
          if (!e.isPlayer(seat)) return fail('not_joined');
          const film = await this.lookup(v, id);
          return film ? reply(e.pick(seat, film)) : fail('unknown_film');
        }
        case 'night2.unpick':
          return reply(e.unpick(seat, str(msg.filmId) ?? ''));
        case 'night2.vote':
          return reply(e.vote(seat, msg.side as number));
        case 'night2.react':
          return reply(e.react(seat));
        case 'night2.host.start':
          return reply(e.start(seat));
        case 'night2.host.end':
          return reply(e.end(seat));
        case 'night2.host.show':
          return reply(e.show(seat));
        case 'night2.host.flip':
          return reply(e.flip(seat));
        case 'night2.host.revote':
          return reply(e.revote(seat));
        case 'night2.host.pause':
          return typeof msg.paused === 'boolean' ? reply(e.pause(seat, msg.paused)) : fail('bad_request');
        case 'night2.host.auto':
          return typeof msg.on === 'boolean' ? reply(e.setAuto(seat, msg.on)) : fail('bad_request');
        case 'night2.host.theme':
          return str(msg.themeId) ? reply(e.setTheme(seat, str(msg.themeId)!)) : fail('bad_request');
        case 'night2.host.filters':
          return typeof msg.filters === 'object' && msg.filters !== null
            ? reply(e.setFilters(seat, msg.filters as Partial<NightFilters>))
            : fail('bad_request');
        case 'night2.host.picks':
          return reply(e.setPicksEach(seat, msg.n as number));
        case 'night2.host.handover':
          return reply(e.handOver(seat, str(msg.playerId) ?? ''));
        case 'night2.host.remove':
          return reply(e.takeOut(seat, str(msg.playerId) ?? ''));
        default:
          return fail('bad_request');
      }
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === 'not_linked') return fail('not_linked');
      log.warn(`${String(msg.type)} failed: ${(err as Error).message}`);
      return { ok: false, code: 'error', error: 'Something went wrong.' };
    }
  }
}
