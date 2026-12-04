// Browser ⇄ server websocket messages at /api/ws (type-only; the web app imports these types).
// Never put a Jellyfin token or a movie night join_url into anything broadcast from here: the join URL only goes
// to the browser that asks for it, as a `joinUrl` reply.

export interface HelloUser {
  /** HA user id. */
  id: string;
  /** Display name. */
  name: string;
  isAdmin: boolean;
  linked: boolean;
  jellyfinName: string | null;
}

export interface TvSummary {
  /** HA device id of the Jamfin TV. */
  id: string;
  name: string;
  available: boolean;
}

export interface Features {
  /** Jamfin protocol 1.4: profiles, active_profile, server, play_item profile/force, link_account. */
  v14: boolean;
  /** Bias light block (protocol 1.5, `bias.available`). */
  bias: boolean;
}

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
  name: string;
  /** Seconds. */
  start: number;
}

export interface NowPlaying {
  title: string | null;
  series: string | null;
  /** film | episode | trailer | preshow | ... (Jamfin's kind). */
  kind: string | null;
  /** Seconds at `positionAt`. */
  position: number | null;
  positionAt: string | null;
  duration: number | null;
  paused: boolean;
  playing: boolean;
  /** HA entity picture (HA-proxied URL) or null. */
  image: string | null;
  private: boolean;
}

export interface Segment {
  kind: string;
  start: number | null;
  end: number | null;
  action: string | null;
}

export interface MovieNightState {
  /** idle | lobby | reveal | match | countdown | tie | bracket | champion | ... */
  phase: string;
  /** True when a join URL exists (ask for it with `movienight.joinUrl`). */
  joinable: boolean;
  /** The sensor attributes except join_url. */
  attrs: Record<string, unknown>;
}

export interface BiasState {
  available: boolean;
  on: boolean;
  mode: string | null;
  modes: string[];
  brightness: number | null;
}

export interface TvState {
  id: string;
  name: string;
  available: boolean;
  /** on | off | unavailable */
  power: 'on' | 'off' | 'unavailable';
  /** Jamfin in the foreground (`foreground`), behind another app (`background`) or unknown (null). */
  app: string | null;
  /** The media player's state (playing, paused, idle, on, off, ...). */
  playerState: string;
  media: NowPlaying | null;
  chapters: { current: number | null; items: Chapter[] };
  audio: TrackOptions;
  subtitles: TrackOptions;
  segment: Segment | null;
  activeProfile: { id: string; name: string } | null;
  profiles: TvProfile[];
  movieNight: MovieNightState;
  server: { id: string; name: string } | null;
  bias: BiasState | null;
  features: Features;
}

export type ServerMessage =
  | { type: 'hello'; version: string; user: HelloUser; tvs: TvSummary[]; tvId: string | null; features: Features }
  | { type: 'tvs'; tvs: TvSummary[]; tvId: string | null }
  | { type: 'tv'; tvId: string; state: TvState | null }
  | { type: 'result'; id: number | string; ok: true; data?: unknown }
  | { type: 'result'; id: number | string; ok: false; code: string; error: string }
  | { type: 'joinUrl'; id?: number | string; tvId: string; url: string | null };

export type TvCommand = 'play' | 'pause' | 'play_pause' | 'stop' | 'seek';

export type ClientMessage =
  | { type: 'tv.select'; id?: number | string; tvId: string }
  | { type: 'tv.command'; id?: number | string; command: TvCommand; position?: number }
  | { type: 'movienight.joinUrl'; id?: number | string }
  | { type: string; id?: number | string; [k: string]: unknown };

// Library REST shapes (/api/library/*), kept in their own file.
export type * from './library-types.js';
