// Browser ⇄ server websocket messages at /api/ws (type-only; the web app imports these types).
// Never put a Jellyfin token or a movie night join_url into anything broadcast from here: the join URL only goes
// to the browser that asks for it, in the result of `night.join`.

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

// TV remote + movie night (task 3): the `tv` message's state, command messages and results.
import type { BusyResult, TvClientMessage, TvState } from './tv-protocol.js';
export type * from './tv-protocol.js';

export type ServerMessage =
  | { type: 'hello'; version: string; user: HelloUser; tvs: TvSummary[]; tvId: string | null; features: Features }
  | { type: 'tvs'; tvs: TvSummary[]; tvId: string | null }
  | { type: 'tv'; tvId: string; state: TvState | null }
  | { type: 'result'; id: number | string; ok: true; data?: unknown }
  | { type: 'result'; id: number | string; ok: false; code: string; error: string }
  | BusyResult;

export type ClientMessage =
  | { type: 'tv.select'; id?: number | string; tvId: string }
  | TvClientMessage
  | { type: string; id?: number | string; [k: string]: unknown };
