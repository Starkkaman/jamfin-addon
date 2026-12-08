// The seam between the guest listener (server/src/guest/server.ts) and the movie night engine (server/src/night/).
// The hub implements one GuestGameBridge per running night and hands it to GuestService.setBridgeProvider(); the
// guest listener never touches the engine, HA or Jellyfin directly. See docs/SPEC.md "Guests" for the contract.
import type { NightClientMessage, NightErrorCode, NightFilmView, NightView } from '../night/protocol.js';

/** A guest's seat in tonight's game. */
export interface GuestSeat {
  /** The engine's public player id ("p3"). */
  playerId: string;
  /** The name the engine accepted (trimmed, ≤ 20 chars, maybe de-duplicated). */
  name: string;
}

export type GuestJoinResult = { ok: true; seat: GuestSeat } | { ok: false; code: NightErrorCode };
export type GuestSendResult = { ok: true; data?: unknown } | { ok: false; code: NightErrorCode };

/** The player messages a guest may send. Everything else (night2.host.*, night2.join, night2.films, night2.themes)
 *  is refused by the guest listener before it reaches the bridge. */
export const GUEST_MESSAGE_TYPES = [
  'night2.leave',
  'night2.rename',
  'night2.view',
  'night2.heartbeat',
  'night2.pick',
  'night2.unpick',
  'night2.vote',
  'night2.react',
] as const;
export type GuestMessageType = (typeof GUEST_MESSAGE_TYPES)[number];
export type GuestClientMessage = Extract<NightClientMessage, { type: GuestMessageType }>;

/** A poster image for one of tonight's films. */
export interface GuestArt {
  body: Buffer;
  contentType: string;
}

export interface GuestGameBridge {
  /**
   * Join (or rejoin) tonight's night as a guest. Never opens a night: no running night → { ok: false, code: 'no_night' }.
   * `seatToken` is an opaque per-device key (already derived from the guest's cookie; safe to keep in engine state,
   * never to send to any client): the same key again returns the same seat (a reload keeps the seat, no duplicate
   * players). The engine enforces max players, max joins per night and name rules ('full', 'joins', 'name', ...).
   */
  join(name: string, seatToken: string): Promise<GuestJoinResult>;
  /** A validated player message from this seat (one of GUEST_MESSAGE_TYPES; `id` stripped). */
  send(seat: GuestSeat, msg: GuestClientMessage): Promise<GuestSendResult>;
  /** Subscribe to this seat's NightView (the same projection an HA player gets; secrecy rules apply). The callback
   *  fires at once with the current view and on every change. Returns the unsubscribe; when a seat has no
   *  subscriber left its page is closed (the engine's heartbeat/away rules decide the rest). */
  onView(seat: GuestSeat, cb: (view: NightView) => void): () => void;
  /** The films that fit tonight's theme + filters (the only films a guest may see, pick or fetch a poster of). */
  filmsTonight(): Promise<NightFilmView[]>;
  /** The poster of one of tonight's films (the listener checks the id against filmsTonight() first); null = none. */
  artFor(id: string, width?: number): Promise<GuestArt | null>;
}

/** Night id → its bridge while that night runs (null = no such night or it has ended: its links stop working). */
export type GuestBridgeProvider = (nightId: string) => GuestGameBridge | null;
