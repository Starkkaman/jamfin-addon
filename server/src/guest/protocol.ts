// Guest page ⇄ guest listener websocket messages at /j/<token>/ws (type-only; web/src/guest imports these types).
// Game pushes are the engine's own `night2` messages (server/src/night/protocol.ts), so guests and HA users share
// one view type. Nothing here ever carries a link token, a seat cookie, a Jellyfin URL or a token.
import type { GuestClientMessage } from './bridge.js';
import type { NightFilmsReply, NightServerMessage } from '../night/protocol.js';

export type { GuestClientMessage } from './bridge.js';
export type { NightFilmView, NightView, NightFilmsReply } from '../night/protocol.js';

export type GuestPageMessage =
  /** Take a seat with this name (1–20 characters). */
  | { type: 'guest.join'; id?: number | string; name: string }
  /** Tonight's films (only those that fit the theme + filters), as NightFilmsReply. */
  | { type: 'guest.films'; query?: string; start?: number; limit?: number; id?: number | string }
  | (GuestClientMessage & { id?: number | string });

export type GuestServerMessage =
  /** On connect: `name` is set when this device already has a seat (reload); null = ask for a name. */
  | { type: 'guest.hello'; name: string | null }
  /** The seat is taken (after guest.join or the automatic rejoin on connect). */
  | { type: 'guest.joined'; name: string }
  /** The link expired, was revoked or the night ended: the page shows "This movie night is over". */
  | { type: 'guest.ended' }
  /** The host took this guest out of the night: the seat is gone (it can't join again tonight). */
  | { type: 'guest.out' }
  | { type: 'result'; id: number | string; ok: true; data?: NightFilmsReply | unknown }
  | { type: 'result'; id: number | string; ok: false; code: string }
  | NightServerMessage;

/** Panel (HA user, /api/ws) commands for guest links, host only; handled by guest/night-bridge.ts before the room.
 *  `night2.host.guestlink` → GuestLinkReply (a new link each time, ≤ 5 live per night); `night2.host.guestrevoke` ends
 *  every link of tonight. Errors: no_night, host_only, not_linked, error (no guest address set). */
export type GuestLinkCommand =
  | { type: 'night2.host.guestlink'; id?: number | string }
  | { type: 'night2.host.guestrevoke'; id?: number | string };

export interface GuestLinkReply {
  /** <guest_base_url>/j/<token>: show it only to the host (QR / share); never log or store it. */
  url: string;
  /** ISO time (6 h at most; the night's end comes first). */
  expiresAt: string;
}
