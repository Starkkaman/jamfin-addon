// GuestGameBridge over the add-on's own movie night (night/room.ts + engine.ts), wired by app.ts.
// - Each night gets a random night id when it opens; when it ends (engine idle) every guest link of it is revoked.
// - Guests sit in seats `guest:<seat key>` (the listener derives the key from the guest's cookie); they never open a
//   night and never host (a handover to a guest is refused).
// - Tonight's films for guests come from the library of the host who made the link (their linked Jellyfin account, or
//   the guest_user account), filtered by theme + host filters, plus the bracket's entries; posters through the
//   artwork proxy with that account (no URL or token reaches the guest).
// - Host commands for the panel: night2.host.guestlink → {url, expiresAt}; night2.host.guestrevoke.
import { randomBytes } from 'node:crypto';
import { log } from '../log.js';
import type { NightEngine } from '../night/engine.js';
import { filmView, fits, type FilmLite } from '../night/filters.js';
import type { NightErrorCode, NightFilmView, NightView } from '../night/protocol.js';
import { filmOf, type NightAccess, type NightReply, type NightViewer } from '../night/room.js';
import type { GuestArt, GuestClientMessage, GuestGameBridge, GuestSeat } from './bridge.js';
import { GuestLinkError, type GuestService } from './server.js';

export const GUEST_LINK_COMMANDS = ['night2.host.guestlink', 'night2.host.guestrevoke'] as const;

export interface GuestNightDeps {
  /** The hub's engine (hub.nightRoom.engine). */
  engine: NightEngine;
  guests: GuestService;
  /** A HA user's Jellyfin access (Library.context; throws when not linked and no guest account). */
  access(haUserId: string, deviceName: string): NightAccess;
  /** A poster of one film with that HA user's Jellyfin account. */
  art(haUserId: string, deviceName: string, itemId: string): Promise<GuestArt | null>;
  filmsTtlMs?: number;
  now?: () => number;
}

const FILM_FIELDS = ['ProductionYear', 'OfficialRating', 'CommunityRating', 'RunTimeTicks', 'Genres', 'Tags', 'Overview', 'SortName'];
const seatOf = (key: string) => `guest:${key}`;
const fail = (code: NightErrorCode | 'error', error: string): NightReply => ({ ok: false, code: code as NightErrorCode, error });

export class GuestNight {
  /** The running night's id (null = no night). */
  nightId: string | null = null;
  /** The HA user whose library guests pick from (the host who made the latest link). */
  private owner: NightViewer | null = null;
  private films: { at: number; owner: string; list: Promise<FilmLite[]> } | null = null;
  /** Guest player id → engine seat. */
  private seats = new Map<string, string>();
  private subs = new Map<string, Set<{ cb: (v: NightView) => void; last: string }>>();
  private readonly now: () => number;
  readonly bridge: GuestGameBridge;

  constructor(private deps: GuestNightDeps) {
    this.now = deps.now ?? Date.now;
    deps.guests.setBridgeProvider((id) => (id === this.nightId && deps.engine.active ? this.bridge : null));
    this.bridge = {
      join: (name, key) => this.join(name, key),
      send: (seat, msg) => this.send(seat, msg),
      onView: (seat, cb) => this.onView(seat, cb),
      filmsTonight: () => this.filmsTonight(),
      artFor: (id) => (this.owner ? deps.art(this.owner.id, this.owner.name, id) : Promise.resolve(null)),
    };
    this.changed();
  }

  /** The engine changed (the hub calls this on every night push): night id, revocation, guest views. */
  changed() {
    const e = this.deps.engine;
    if (e.active && !this.nightId) {
      this.nightId = `n-${randomBytes(9).toString('base64url')}`;
    } else if (!e.active && this.nightId) {
      const ended = this.nightId;
      this.nightId = null;
      this.owner = null;
      this.films = null;
      this.seats.clear();
      this.deps.guests.revokeGuestLinks(ended);
    }
    for (const [playerId, set] of this.subs) {
      const seat = this.seats.get(playerId);
      if (!seat) continue;
      const view = e.view(seat);
      const raw = JSON.stringify(view);
      for (const s of set) {
        if (s.last === raw) continue;
        s.last = raw;
        s.cb(view);
      }
    }
  }

  /** Guest-link host commands and the handover guard; null = not ours (NightRoom handles it). */
  async command(viewer: NightViewer, msg: Record<string, unknown>): Promise<NightReply | null> {
    const e = this.deps.engine;
    if (msg.type === 'night2.host.handover') {
      const to = e.view(null).players.find((p) => p.id === msg.playerId);
      return to?.kind === 'guest' ? fail('bad_request', 'Guests can’t host: hand over to a Home Assistant player.') : null;
    }
    if (!(GUEST_LINK_COMMANDS as readonly unknown[]).includes(msg.type)) return null;
    if (!e.active || !this.nightId) return fail('no_night', 'No movie night is running.');
    if (!e.view(`ha:${viewer.id}`).me?.host) return fail('host_only', 'Only the host can do that.');
    if (msg.type === 'night2.host.guestrevoke') {
      this.deps.guests.revokeGuestLinks(this.nightId);
      return { ok: true };
    }
    try {
      this.deps.access(viewer.id, viewer.name);
    } catch {
      return fail('not_linked', 'Link your Jellyfin account first.');
    }
    if (this.owner?.id !== viewer.id) this.films = null;
    this.owner = { id: viewer.id, name: viewer.name };
    try {
      return { ok: true, data: this.deps.guests.createGuestLink(this.nightId) };
    } catch (err) {
      if (err instanceof GuestLinkError && err.code === 'no_base_url') {
        return fail('error', 'Set the Movie night guest address in the add-on options first.');
      }
      return fail('no_night', 'No movie night is running.');
    }
  }

  private async join(name: string, key: string) {
    const e = this.deps.engine;
    if (!e.active) return { ok: false as const, code: 'no_night' as const };
    const seat = seatOf(key);
    const r = e.join(seat, 'guest', name);
    if (!r.ok) return r;
    const me = e.view(seat).me;
    if (!me) return { ok: false as const, code: 'gone' as const };
    this.seats.set(me.id, seat);
    return { ok: true as const, seat: { playerId: me.id, name: me.name } };
  }

  private async send(s: GuestSeat, msg: GuestClientMessage) {
    const e = this.deps.engine;
    const seat = this.seats.get(s.playerId);
    if (!seat || !e.isPlayer(seat)) return { ok: false as const, code: (e.active ? 'gone' : 'no_night') as NightErrorCode };
    switch (msg.type) {
      case 'night2.leave': {
        const r = e.leave(seat);
        if (r.ok) this.seats.delete(s.playerId);
        return r;
      }
      case 'night2.rename':
        return e.rename(seat, msg.name);
      case 'night2.view':
        return { ok: true as const, data: e.view(seat) };
      case 'night2.heartbeat':
        return e.heartbeat(seat);
      case 'night2.pick': {
        const film = (await this.ownerFilms()).find((f) => f.id === msg.filmId);
        return film ? e.pick(seat, film) : { ok: false as const, code: 'unfit' as const };
      }
      case 'night2.unpick':
        return e.unpick(seat, msg.filmId);
      case 'night2.vote':
        return e.vote(seat, msg.side);
      case 'night2.react':
        return e.react(seat);
      default:
        return { ok: false as const, code: 'bad_request' as const };
    }
  }

  private onView(s: GuestSeat, cb: (v: NightView) => void): () => void {
    const seat = this.seats.get(s.playerId);
    let set = this.subs.get(s.playerId);
    if (!set) this.subs.set(s.playerId, (set = new Set()));
    const sub = { cb, last: '' };
    set.add(sub);
    if (seat) {
      const view = this.deps.engine.view(seat);
      sub.last = JSON.stringify(view);
      cb(view);
    }
    return () => {
      set.delete(sub);
      if (!set.size) this.subs.delete(s.playerId);
    };
  }

  /** The owner's films (cached), unfiltered. */
  private ownerFilms(): Promise<FilmLite[]> {
    const o = this.owner;
    if (!o) return Promise.resolve([]);
    if (this.films && this.films.owner === o.id && this.now() - this.films.at < (this.deps.filmsTtlMs ?? 60_000)) return this.films.list;
    let acc: NightAccess;
    try {
      acc = this.deps.access(o.id, o.name);
    } catch {
      return Promise.resolve([]);
    }
    const list = acc.session
      .items(acc.userId, { includeItemTypes: ['Movie'], recursive: true, sortBy: ['SortName'], sortOrder: 'Ascending', fields: FILM_FIELDS, limit: 5000 })
      .then((r) => (r.Items ?? []).map(filmOf));
    const entry = { at: this.now(), owner: o.id, list };
    this.films = entry;
    list.catch((err: Error) => {
      log.warn(`guest films: ${err.message}`);
      if (this.films === entry) this.films = null;
    });
    return list;
  }

  /** Films that fit tonight's theme + filters (from the link owner's library) plus the bracket's entries. */
  private async filmsTonight(): Promise<NightFilmView[]> {
    const e = this.deps.engine;
    if (!e.active) return [];
    const eff = e.effective();
    const out = new Map<string, NightFilmView>();
    for (const f of await this.ownerFilms().catch(() => [] as FilmLite[])) if (fits(eff, f)) out.set(f.id, filmView(f));
    for (const entry of e.view(null).entries) if (!out.has(entry.film.id)) out.set(entry.film.id, entry.film);
    return [...out.values()];
  }
}
