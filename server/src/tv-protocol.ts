// Wire types of the TV remote and movie night (type-only; re-exported by protocol.ts for the web app).
// Never put a movie night join_url in any of these states: it only goes to the asking browser, in the result of
// `night.join`.

export interface TvProfile {
  id: string;
  name: string;
  /** HA-proxied picture URL or null. */
  picture: string | null;
}

export interface TrackOptions {
  options: string[];
  current: string | null;
}

export interface Chapter {
  /** Seconds. */
  start: number;
  name: string;
}

/** film | episode | trailer | preview (Jamfin's pre-show and other previews). */
export type MediaKind = 'film' | 'episode' | 'trailer' | 'preview';

export interface TvItem {
  /** Jellyfin item id (null for a private profile or a preview without one). */
  id: string | null;
  title: string | null;
  /** Series name for an episode. */
  series: string | null;
  year: number | null;
  /** Poster through the add-on's artwork proxy (relative to the panel: `art/<id>/Primary?w=…`), or null. */
  poster: string | null;
}

export interface Segment {
  /** intro | recap | credits | preview | commercial | intermission */
  kind: string;
  /** Seconds (where Skip jumps to), or null. */
  end: number | null;
  action: string | null;
}

export interface BiasState {
  available: boolean;
  on: boolean;
  mode: string | null;
  modes: string[];
  brightness: number | null;
}

export interface NightFilm {
  id: string | null;
  title: string | null;
  year: number | null;
  poster: string | null;
}

export interface NightPlayer {
  name: string;
  emoji: string | null;
  colour: string | null;
  picked: number;
  of: number;
  away: boolean;
  host: boolean;
}

export interface NightMatchup {
  a: NightFilm | null;
  b: NightFilm | null;
  /** Names of the players who voted. */
  voted: string[];
  winner: 'a' | 'b' | null;
  votesA: number | null;
  votesB: number | null;
  coinFlip: boolean | null;
}

/** Movie night as the browsers see it (no join URL). */
export interface NightState {
  /** idle | lobby | reveal | match | countdown | tie | bracket | champion | ... */
  phase: string;
  /** A lobby is open and can be joined (`night.join` returns the URL to the asker only). */
  joinable: boolean;
  countdown: { kind: string | null; endsAt: string } | null;
  theme: string | null;
  /** Themes `night.start` accepts. */
  themes: string[];
  picksPerPlayer: number | null;
  autoAdvance: boolean | null;
  /** The host's player name. */
  host: string | null;
  round: { number: number | null; name: string | null; match: number | null; matches: number | null } | null;
  players: NightPlayer[];
  matchup: NightMatchup | null;
  champion: NightFilm | null;
}

export interface TvState {
  /** HA device id of the Jamfin TV. */
  id: string;
  name: string;
  available: boolean;
  power: 'on' | 'off' | 'unavailable';
  /** Jamfin is in the foreground on the TV. */
  jamfinOpen: boolean;
  playing: boolean;
  paused: boolean;
  kind: MediaKind | null;
  item: TvItem | null;
  /** Seconds at `updatedAt`; extrapolate while `playing`. */
  position: number | null;
  duration: number | null;
  /** ISO time of `position`. */
  updatedAt: string | null;
  chapters: Chapter[];
  chapter: number | null;
  audio: TrackOptions;
  subtitles: TrackOptions;
  segment: Segment | null;
  /** Protocol 1.4 (id may be withheld for a private profile). */
  activeProfile: { id: string | null; name: string } | null;
  /** Protocol 1.4. */
  profiles: TvProfile[];
  /** The film's dominant colour (#rrggbb) or null. */
  filmColour: string | null;
  /** Protocol 1.5, only when the TV reports it. */
  bias: BiasState | null;
  /** The Jellyfin server the TV uses (protocol 1.4; never its URL or addresses). */
  server: { id: string; name: string } | null;
  night: NightState;
  features: { v14: boolean; bias: boolean; launch: boolean };
}

/** `tv.play` result data. */
export interface PlayResult {
  /** Played as the requester's Jellyfin profile (false: protocol 1.3 or not linked). */
  profile: boolean;
  /** Why not, when `profile` is false. */
  note?: string;
}

/** `night.join` result data: only ever sent to the browser that asked. */
export interface NightJoin {
  joinUrl: string;
  name: string;
  /** #rrggbb, stable per HA user. */
  colour: string;
}

/** `tv.play` refused because another profile is watching (show the top alert; retry with `force: true`). */
export interface BusyResult {
  type: 'result';
  id: number | string;
  ok: false;
  code: 'busy';
  error: string;
  profileName: string;
  /** Null when the profile is private. */
  title: string | null;
  positionS: number | null;
}

type WithId = { id?: number | string };

export type TvClientMessage = WithId &
  (
    | { type: 'tv.play'; itemId: string; fromStart?: boolean; trailer?: boolean; force?: boolean }
    | { type: 'tv.pause' }
    | { type: 'tv.resume' }
    | { type: 'tv.toggle' }
    | { type: 'tv.stop' }
    | { type: 'tv.seek'; seconds: number }
    | { type: 'tv.stepChapter'; delta: 1 | -1 }
    | { type: 'tv.skipSegment' }
    | { type: 'tv.audio'; option: string }
    | { type: 'tv.subtitles'; option: string }
    | { type: 'tv.chapter'; index: number }
    | { type: 'tv.bias'; on?: boolean; mode?: string; brightness?: number }
    | {
        type: 'night.start';
        theme: string | null;
        picksPerPlayer: number;
        maxRating?: string | null;
        maxMinutes?: number | null;
        unwatchedOnly?: boolean;
      }
    | { type: 'night.control'; command: 'reveal' | 'show_now' | 'flip_now' | 'revote' | 'pause' | 'resume' | 'end' }
    | { type: 'night.trailer'; side: 'a' | 'b' }
    | { type: 'night.join' }
  );
