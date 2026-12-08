// Movie night in the add-on ("night2"): wire types between the browser (HA users and one-night guests) and the
// add-on's own game engine (server/src/night/). Type-only; re-exported by server/src/protocol.ts for the web app.
//
// Secrecy rules every projection follows (engine.ts `view()`):
// - before the bracket starts nobody sees anyone else's picks or who picked what (players show counts only);
// - votes are never shown before a matchup's result (only whether a player has voted, and one's own vote);
// - from the bracket on, films carry "picked by" names.
// The old `night.*` messages (tv-protocol.ts) drive the TV's own game through the integration; these are separate.

/** Same words as the integration's movie night phase sensor. `idle` = no night. `bracket` = the bracket between
 *  matchups (its first showing starts with the picks reveal, `intro`); `match` = voting; `countdown` = everyone voted,
 *  results in a few seconds; `tie` = tied, coin flip coming; `reveal` = a matchup's result (winner + counts);
 *  `champion` = the night's film. */
export type NightPhase = 'idle' | 'lobby' | 'reveal' | 'match' | 'countdown' | 'tie' | 'bracket' | 'champion';

/** An HA user (ingress) or a guest with a one-night link. */
export type NightPlayerKind = 'ha' | 'guest';

/** Host filter ladder (null = Any). */
export type NightMaxRating = 'G' | 'PG' | 'PG-13' | 'R' | 'NC-17';

/** A film as movie night shows it (no Jellyfin URLs or tokens; posters via /art/<id>/Primary for HA users). */
export interface NightFilmView {
  id: string;
  title: string;
  year: number | null;
  runtimeMin: number | null;
  officialRating: string | null;
  communityScore: number | null;
  genres: string[];
  overview: string | null;
}

export interface NightThemeView {
  /** 'any' (Anything), 'genre:<Name>', or a Categories plugin theme id. */
  id: string;
  name: string;
  kind: 'any' | 'genre' | 'category';
  /** Categories tab group (later); null for any / genre. */
  group: string | null;
}

/** The host's filters on top of the theme. Every field set must match. */
export interface NightFilters {
  maxRating: NightMaxRating | null;
  /** With a max rating: let unrated films in too. */
  unratedOk: boolean;
  fromYear: number | null;
  toYear: number | null;
  maxMinutes: number | null;
  unwatchedOnly: boolean;
  /** Lowest community score (whole stars 1..9; unknown = out). */
  minScore: number | null;
  genresIn: string[];
  genresOut: string[];
}

export interface NightPlayerView {
  /** Public player id ("p3"). Not the seat token. */
  id: string;
  name: string;
  kind: NightPlayerKind;
  host: boolean;
  away: boolean;
  /** How many films they picked (never which, before the bracket). */
  picks: number;
  /** Has all their picks. */
  ready: boolean;
  /** During a match: has voted (never which side before the result). */
  voted: boolean;
}

/** The viewer's own seat. */
export interface NightMe {
  id: string;
  name: string;
  kind: NightPlayerKind;
  host: boolean;
  /** Own picks, in pick order. */
  picks: NightFilmView[];
  /** Own picks the latest theme / filter change took back (shown once as a notice; cleared on the next pick). */
  dropped: NightFilmView[];
  /** Own vote in the current match (0 = a, 1 = b). */
  vote: 0 | 1 | null;
}

/** A film in the bracket with everyone who picked it (only from the bracket on). */
export interface NightEntryView {
  film: NightFilmView;
  pickedBy: { id: string; name: string }[];
}

export interface NightMatchView {
  /** "Final", "Semi-final", "Quarter-final", "Round n". */
  round: string;
  /** 1-based number among playable matches, and their total ("Match 3 of 7"). */
  no: number;
  of: number;
  a: string;
  b: string;
  /** Players who count for "everyone voted" (present, or away but voted) and how many of them voted. */
  voters: number;
  voted: number;
  /** A revote after a tie. */
  sudden: boolean;
}

export interface NightOutcomeView {
  winner: string;
  loser: string;
  /** [a, b] counts. */
  votes: [number, number];
  how: 'votes' | 'coin' | 'skip';
}

export interface NightRoundView {
  name: string;
  /** Film ids; a null side in round 1 is a bye (later rounds: not decided yet). */
  matches: { a: string | null; b: string | null; winner: string | null }[];
}

export interface NightCountdownView {
  /** results = votes in, coin = tie flip, next = after a result, open = next matchup opens. */
  kind: 'results' | 'coin' | 'next' | 'open';
  /** Ms until it fires, at the time the view was made (clients count down locally). */
  leftMs: number;
  /** Its full length as shown ("Results in 3"). */
  ms: number;
  /** Ms before the shown count starts (the picks reveal before the first matchup). */
  waitMs: number;
}

/** The whole night as one viewer may see it. Pushed on every change as `{type: 'night2', view}`. */
export interface NightView {
  /** Bumps on every change. */
  v: number;
  phase: NightPhase;
  /** null = not joined (a spectator HA user: may join while there is room). */
  me: NightMe | null;
  players: NightPlayerView[];
  maxPlayers: number;
  picksEach: number;
  theme: NightThemeView;
  filters: NightFilters;
  /** Advance on its own (default on); off = the host presses every step. */
  auto: boolean;
  /** The host paused the countdowns. */
  paused: boolean;
  /** Host view only: Start would work now (≥ 2 distinct films). Always false for others. */
  canStart: boolean;
  /** [] in the lobby (secret picks). */
  entries: NightEntryView[];
  bracket: NightRoundView[] | null;
  /** The matchup on screen (match / countdown / tie / reveal) or next up (bracket). */
  match: NightMatchView | null;
  /** Counts appear here only with the result. */
  last: NightOutcomeView | null;
  countdown: NightCountdownView | null;
  /** The picks reveal at the start of the bracket is running: ms left. */
  introMs: number;
  champion: NightEntryView | null;
}

/** Error codes in `result.code` for night2.* commands. */
export type NightErrorCode =
  | 'no_night'
  | 'not_joined'
  | 'full'
  | 'joins'
  | 'name'
  | 'name_taken'
  | 'gone'
  | 'not_now'
  | 'host_only'
  | 'picks_full'
  | 'already'
  | 'unfit'
  | 'unknown_film'
  | 'rate_limited'
  | 'not_linked'
  | 'bad_request';

/** `night2.themes` reply data. */
export interface NightThemesReply {
  themes: NightThemeView[];
}

/** `night2.films` reply data: films that fit tonight's theme + filters, for the viewer's own library. */
export interface NightFilmsReply {
  films: NightFilmView[];
  start: number;
  total: number;
}

/** Messages the browser sends (each may carry `id` for its `result`). Guests send the same set (later task). */
export type NightClientMessage =
  /** Join (opens the lobby when no night runs; the first to join hosts). HA users default to their HA name. */
  | { type: 'night2.join'; id?: number | string; name?: string }
  | { type: 'night2.leave'; id?: number | string }
  | { type: 'night2.rename'; id?: number | string; name: string }
  /** Ask for the current view (also sent on connect when a night runs). */
  /** HA users only (the hub answers; never a guest): the champion on the Jellyfin web app → NightJellyfinReply. */
  | { type: 'night2.jellyfin'; id?: number | string }
  | { type: 'night2.view'; id?: number | string }
  /** Presence; the browser sends it every ~15 s while the night page is open. */
  | { type: 'night2.heartbeat'; id?: number | string }
  | { type: 'night2.themes'; id?: number | string }
  | { type: 'night2.films'; id?: number | string; query?: string; start?: number; limit?: number }
  | { type: 'night2.pick'; id?: number | string; filmId: string }
  | { type: 'night2.unpick'; id?: number | string; filmId: string }
  /** 0 = a, 1 = b; may change until the countdown ends. */
  | { type: 'night2.vote'; id?: number | string; side: 0 | 1 }
  /** Later: rate-limited reactions. */
  | { type: 'night2.react'; id?: number | string; side: 0 | 1; emoji: number }
  // Host only.
  | { type: 'night2.host.start'; id?: number | string }
  /** Ends the night for everyone (back to idle). */
  | { type: 'night2.host.end'; id?: number | string }
  /** Fires the armed step now (Show results now / Next now / Open now); with auto off: the next step. */
  | { type: 'night2.host.show'; id?: number | string }
  /** Tie: flip the coin now; during a vote: settle the match by a coin at once. */
  | { type: 'night2.host.flip'; id?: number | string }
  | { type: 'night2.host.revote'; id?: number | string }
  | { type: 'night2.host.pause'; id?: number | string; paused: boolean }
  | { type: 'night2.host.auto'; id?: number | string; on: boolean }
  | { type: 'night2.host.theme'; id?: number | string; themeId: string }
  /** Partial: only the given fields change. */
  | { type: 'night2.host.filters'; id?: number | string; filters: Partial<NightFilters> }
  | { type: 'night2.host.picks'; id?: number | string; n: number }
  | { type: 'night2.host.handover'; id?: number | string; playerId: string }
  | { type: 'night2.host.remove'; id?: number | string; playerId: string };

/** Pushes from the server. */
export type NightServerMessage =
  | { type: 'night2'; view: NightView }
  | { type: 'night2.reaction'; side: 0 | 1; emoji: number; by: string };

/** night2.jellyfin reply: <the Jellyfin server>/web/#/details?id=<champion id>. */
export interface NightJellyfinReply {
  url: string;
}
