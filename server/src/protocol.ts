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
  /** For the TV picker: off (or unavailable), on, or playing (paused counts as playing). */
  state: 'off' | 'on' | 'playing';
}

export interface Features {
  /** Jamfin protocol 1.4: profiles, active_profile, server, play_item profile/force, link_account. */
  v14: boolean;
  /** Bias light block (protocol 1.5, `bias.available`). */
  bias: boolean;
  /** The integration can power the TV on / start Jamfin itself (`can_launch: true`: a launch or power-on entity is
   *  configured). Without it the panel asks people to open Jamfin on the TV. */
  launch: boolean;
}

// TV remote + movie night (task 3): the `tv` message's state, command messages and results.
import type { BusyResult, TvClientMessage, TvState } from './tv-protocol.js';
export type * from './tv-protocol.js';
// Movie night in the add-on (night2.*): engine-owned game, per-viewer views.
import type { NightClientMessage, NightServerMessage } from './night/protocol.js';
export type * from './night/protocol.js';
export type { GuestLinkReply } from './guest/protocol.js';

export type ServerMessage =
  | { type: 'hello'; version: string; user: HelloUser; tvs: TvSummary[]; tvId: string | null; features: Features }
  | { type: 'tvs'; tvs: TvSummary[]; tvId: string | null }
  | { type: 'tv'; tvId: string; state: TvState | null }
  | { type: 'result'; id: number | string; ok: true; data?: unknown }
  | { type: 'result'; id: number | string; ok: false; code: string; error: string }
  | AccountProgressMessage
  | NightServerMessage
  | BusyResult;

export type ClientMessage =
  | { type: 'tv.select'; id?: number | string; tvId: string }
  | TvClientMessage
  | NightClientMessage
  | { type: string; id?: number | string; [k: string]: unknown };

// --- Accounts (task 4) ---------------------------------------------------------------------------------------------
// Commands: account.status, account.list (admin), account.linkViaTv {profileId}, account.linkViaCode,
// account.linkViaPassword {username, password}, account.cancel, account.unlink, account.unlinkOther {haUserId} (admin).
// The link commands take `guest: true` (admins, guest_user option set) to link the guest account instead.
// No reply or push ever carries a Jellyfin token or a password.

export type LinkMethod = 'tv' | 'code' | 'password';

/** Error codes of the account commands (`result.code`). */
export type AccountErrorCode =
  | 'declined'
  | 'timeout'
  | 'busy'
  | 'rate_limited'
  | 'error'
  | 'quick_connect_disabled'
  | 'invalid_credentials'
  | 'expired'
  | 'cancelled'
  | 'no_tv'
  | 'not_supported'
  | 'unknown_profile'
  | 'not_linked'
  | 'forbidden'
  | 'guest_disabled'
  | 'guest_mismatch'
  | 'unknown_user'
  | 'no_server'
  | 'jellyfin_unreachable'
  | 'bad_request';

export interface AccountStatus {
  linked: boolean;
  jellyfinName: string | null;
  /** The linked Jellyfin user id (not a secret; the browser compares it with the TV's active profile). */
  jellyfinUserId: string | null;
  serverName: string | null;
  method: LinkMethod | null;
  /** Unlinked and a guest account exists: browsing (read-only) as the guest. */
  asGuest: boolean;
}

export interface AccountListEntry {
  /** HA user id. */
  id: string;
  name: string;
  isAdmin: boolean;
  linked: boolean;
  jellyfinName: string | null;
  serverName: string | null;
  method: LinkMethod | null;
  linkedAt: string | null;
}

export interface GuestStatus {
  /** The guest_user option (a Jellyfin user name) or null when unset (guest view off). */
  configured: string | null;
  linked: boolean;
  jellyfinName: string | null;
}

/** account.list reply data. */
export interface AccountList {
  users: AccountListEntry[];
  guest: GuestStatus;
}

/**
 * Progress of a link flow, pushed to the browser that started it:
 * waiting_tv (the TV asks; `deadline`), waiting_code (enter `code` in a Jellyfin app until `deadline`),
 * authorizing (approved; fetching the session), linked (done; `status`), failed (`code` + `error`).
 */
export interface AccountProgressMessage {
  type: 'account.progress';
  flow: LinkMethod;
  guest: boolean;
  state: 'waiting_tv' | 'waiting_code' | 'authorizing' | 'linked' | 'failed';
  /** ISO time. */
  deadline?: string;
  /** Quick Connect code (waiting_code only). */
  quickConnectCode?: string;
  status?: AccountStatus;
  code?: AccountErrorCode;
  error?: string;
}
// Library REST shapes (/api/library/*), kept in their own file.
export type * from './library-types.js';
