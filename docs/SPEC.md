# Jamfin add-on — spec

A Home Assistant add-on with its own sidebar panel (ingress) for **Jamfin**, a Jellyfin client for Android TV.
It browses the Jellyfin library directly (TV off or Jamfin closed is fine), plays things on the TV, remote-controls
what is playing, runs Jamfin's movie night game, and gives every Home Assistant user their own Jellyfin account.

## Goals
- A real media browser per HA user: libraries (Movies, Shows, Collections, Blu-ray / any Jellyfin library), search,
  sort (A–Z, recently added, year, rating, runtime), filters (unwatched, genre, decade, 4K/HDR, tags), A–Z jump,
  Continue watching, Next up, Recently added, collections. Film / show / season / episode detail pages.
- Trailers: play on this device (local Jellyfin trailers streamed through the add-on), or on the TV. Remote
  (YouTube) trailers open externally.
- Play on the TV as the person's own Jellyfin profile: Resume / From start / episode. If another profile is playing,
  a blocking alert at the top ("<name> is watching <title> on the TV (<pos> in)"); Play stays disabled until the
  user taps **Got it**; the next play then sends `force: true`.
  A series nobody has started gets "Play S1 · E1" (Jellyfin's next up, else the first episode the account hasn't
  watched; specials last); started series keep Resume / Next up.
- Several Jamfin TVs: the "ON <TV>" header of the desktop rail and of On the TV is a button (only with 2+ TVs) that
  opens a small list (name + off / on / playing); picking sends `tv.select` (stored per HA user) and play, remote,
  busy alert and rail follow that TV. The `tvs` list (`TvSummary.state`) is re-pushed when a TV's state changes.
- "On the TV" remote: artwork, readout timecode + left, chapter-tick scrubber (drag = seek), prev chapter / −10 /
  play-pause / +30 / next chapter, Skip <segment> when available, Chapters / Audio / Subtitles lists, Stop (asks
  first, inline, when the TV plays under someone else's profile or the viewer is a guest; 6 s or a TV change cancels).
  Desktop rail with nothing playing: the viewer's own Continue watching (≤ 6 rows; row → detail, play key → the TV).
  Bias light block when the TV has one: on/off + mode (Match the picture / Film colour / Warm white) + brightness.
- Movie night: setup (theme from the integration's list, films per player 1–5, max rating, max length, unwatched
  only) → "Open the lobby on <TV>"; live phases (lobby, reveal, match, countdown, tie, bracket, champion) with host
  controls; household members **Join from their own panel** (name + colour from their HA account); guests still scan
  the TV's QR code. Champion → Play it on the TV.
- Accounts: each HA user links once to a Jellyfin user. Easy path: pick the profile → the TV asks to confirm
  (Jamfin `link_account`, Cancel focused) → Jellyfin Quick Connect is authorized → the add-on stores that user's
  token. Fallbacks: type a Quick Connect code in any Jellyfin app, or username + password. Unlinked users see a
  configurable guest view (none / a chosen guest Jellyfin user). Admins can unlink others and override the server.
- Phone, tablet, desktop layouts (mockups: Home, Media browser, Film, Trailer, On the TV, Movie night, Accounts,
  TV prompt, Desktop). House look: dark "Hi-Fi" tokens (night) and a day variant, Jost + IBM Plex Mono, flat
  colour, square corners, text ≥ 15 / 13 / 12 px, targets ≥ 44 px.

## Non-goals (v1)
- Playing video on the phone other than trailers. Transcoding control. Editing library metadata.
- Replacing the Jamfin integration: it stays for entities, automations and events.

## Architecture
- `addon/` (add-on folder: config.yaml with ingress + panel icon `mdi:filmstrip-box`, panel title "Jamfin",
  homeassistant_api, Dockerfile, run.sh with-contenv, DOCS.md, CHANGELOG.md, icon/logo, translations),
  `repository.yaml` at the root (HA add-on repository).
- `server/` Node 22 + TypeScript:
  - **ingress.ts**: only the Supervisor ingress proxy (172.30.32.2) may connect (dev mode only with `JAMFIN_DEV=1`).
    The HA user comes from `X-Remote-User-Id` / `-Name` / `-Display-Name`, trusted only from the proxy.
    Admin = HA user is_admin (looked up over HA WS `config/auth/list` once and cached).
  - **ha.ts**: HA WebSocket via `ws://supervisor/core/websocket` with SUPERVISOR_TOKEN: states + subscribe, call
    services (with `return_response`), config entries. Finds the Jamfin device(s) by the integration's entities.
  - **jellyfin.ts**: Jellyfin REST client per HA user (token from the store); server URL from the Jamfin
    integration's `server` attribute (protocol v1.4) or the add-on option `jellyfin_url`. DeviceId per HA user:
    "Jamfin for Home Assistant (<HA user name>)". Items, search, resume, next up, views, filters, images,
    trailers (local `/Items/{id}/LocalTrailers`, RemoteTrailers), Quick Connect (Initiate / Connect / Authenticate).
  - **artwork.ts**: image proxy `/art/...` with the user's token, in-memory LRU + disk cache in /data/cache, never
    exposing Jellyfin tokens to the browser.
  - **trailer.ts**: `/trailer/{itemId}` streams a local trailer with Range support (direct stream; no transcoding in v1;
    if the codec isn't browser-playable, ask Jellyfin for a progressive mp4 transcode `/Videos/{id}/stream.mp4`).
  - **tv.ts**: TV control through the Jamfin integration's actions and entities (play_item with profile + from_start
    + force, seek, media_player transport, select options for audio/subs/chapter, skip segment, movie night actions,
    link_account, bias). Live state pushed to browsers over `/api/ws`.
  - **accounts.ts**: per-HA-user links in `/data/accounts.json` (0600): { haUserId → { jellyfinUserId, name, token,
    serverId, linkedAt } }. Tokens never leave the server, never in logs.
  - **hub.ts / api**: `/api/ws` (state + commands) and small REST endpoints for library pages.
- `web/` Vite + TypeScript, no framework (like Huey): router (hash), views per mockup, components.
- `test/`: fake Jellyfin (Demo library with invented titles, users, Quick Connect, trailers as tiny mp4/webm), fake HA
  (jamfin entities and actions incl. v1.4), vitest unit tests, Playwright UI tests, `tools/privacy-check.sh`.

## Jamfin integration contract (jamfin-ha, protocol v1.3 now, v1.4 coming)
v1.3 (released): media_player.<tv> (browse/search, play/pause/seek), sensors playback/media_kind/chapter/segment/
profile/film_colour/movie_night (themes, players, matchup, champion, join_url), selects audio_track/subtitles/chapter
(chapters attr), buttons next/previous chapter, skip_segment, go_home, start_movie_night, images; actions play_item
(from_start), seek, browse (response), start_movie_night, movienight_control, movienight_trailer.
v1.4 (final names, Jamfin TV 0.9.3 + jamfin-ha 0.5.0, pending release):
- `play_item` / `start_movie_night` gain `profile` (Jellyfin user id) and `force` (bool). A refusal raises
  `busy_other_profile` with `{profile_name, title, position_s}` (title null for a private profile). No profile picked
  yet → `profile` simply picks it. jamfin-ha launches Jamfin via Control Freak when configured, waits ≤ 15 s for the
  hello and retries once; else `not_in_foreground` / `offline`.
- `play_item {item, trailer: true}` plays the item's first local trailer on the TV as a preview.
- State `profiles: [{id, name, picture}]` (picture = HA-proxied URL or null), `active_profile: {id, name} | null`.
  The busy alert uses active_profile.name + the media player's title/position ("<name> is watching something" when
  the title is withheld).
- `jamfin.link_account {code, profile, requester}` → event `link_account {result: approved|declined|timeout|busy|
  rate_limited|error, profile, requester}`. TV prompt: Cancel focused, 60 s, refused while a film plays, 3 per 10 min.
- State `server: {id, name, url, addresses[]}`.
v1.5 (next): `bias: {available, on, mode, modes[], brightness}` (modes picture | film | warm) + `jamfin.set_bias {on?,
mode?, brightness?}`; Jamfin drives the strip, the add-on only mirrors; hide the block when `available` is false.
Proposed (not in jamfin-ha yet): `can_launch: true` on the media player (or profile sensor) when a launch or power-on
entity is configured; only then does the panel say "Jamfin opens when you play", else "Open Jamfin on the TV to play".
The add-on gives play_item / start_movie_night 60 s (power-on + launch wait + retry), other calls 15 s.
Everything v1.4 is feature-detected: missing → the related UI hides or falls back (e.g. manual server URL, no
"confirm on the TV" linking, play without profile).

## Movie night (add-on game)
The add-on runs the whole game (`server/src/night/`, rules ported from Jamfin TV's movie night v3); the TV does nothing
until "Play on the TV" (the normal play flow). Players: HA users (seat `ha:<HA user id>`, default name = HA display
name) and, in a later task, guests with a one-night link. Wire types: `server/src/night/protocol.ts`.
- Rules: 12 players, names ≤ 20, 60 joins a night; first to join hosts; away after 45 s without a heartbeat (not
  counted for "everyone voted"); in the lobby a player away 180 s with no picks is dropped; the same seat rejoining keeps
  its player. Picks 1–5 (default 2), only films fitting theme + host filters. Start: host with ≥ 2 distinct films, or by
  itself (auto on) when ≥ 2 present players all have their picks. Bracket: distinct films in first-pick order, next
  power of 2, random byes straight into round 2, round-1 pairs swapped so one picker's films don't meet where avoidable.
  All voted → Results in 3 s; tie → coin in 5 s; after a result → next matchup in 6 s; next matchup opens after 5 s
  (the first waits for the picks reveal). Auto off: the host presses every step.
- Secrecy (`NightEngine.view`): before the bracket nobody sees others' picks (players show counts); votes only show as
  "voted" until the result; from the bracket on, entries carry "picked by" names.
- Push `{type: 'night2', view: NightView}` to every HA-user socket on each change (own projection, deduped), and after
  `hello`. NightView: v, phase (idle|lobby|reveal|match|countdown|tie|bracket|champion), me (own picks, dropped notice,
  vote) or null, players (counts, ready, voted, away, host), picksEach, theme, filters, auto, paused, canStart (host),
  entries (none in the lobby), bracket rounds, match (round, no/of, a, b, voters/voted, sudden), last (winner, votes,
  how), countdown (kind, leftMs, ms, waitMs), introMs (picks reveal), champion.
- Commands (each answered by `result`; failures carry `code`: no_night, not_joined, full, joins, name, name_taken,
  gone, not_now, host_only, picks_full, already, unfit, unknown_film, rate_limited, not_linked, bad_request):
  - `night2.join {name?}` opens the lobby when idle (HA users only) or joins; `night2.leave`; `night2.rename {name}`;
    `night2.view` → view; `night2.heartbeat` (every ~15 s on the night page).
  - `night2.themes` → `{themes}`: Anything + the viewer's library genres (Categories themes later).
  - `night2.films {query?, start?, limit ≤ 100}` → `{films, start, total}`: the viewer's own Jellyfin films (linked or
    guest account) that fit tonight's theme + filters, A–Z.
  - `night2.pick {filmId}` / `night2.unpick {filmId}` (lobby); `night2.vote {side: 0|1}` (changeable until the result);
    `night2.react` (later: rate-limited).
  - Host: `night2.host.start`, `.end` (back to idle), `.show` (fire the armed step now / next step), `.flip` (coin now),
    `.revote`, `.pause {paused}`, `.auto {on}`, `.theme {themeId}` ('any' | 'genre:<Name>'), `.filters {filters}`
    (partial: maxRating G|PG|PG-13|R|NC-17|null, unratedOk, fromYear/toYear, maxMinutes, unwatchedOnly, minScore,
    genresIn/Out), `.picks {n}`, `.handover {playerId}`, `.remove {playerId}`. A theme or filter change drops picks
    that no longer fit and tells their owners (`me.dropped`).
- `night2.jellyfin` (HA users only; answered by the hub, never forwarded for guests) → `{url}` =
  `<Jellyfin server>/web/#/details?id=<champion id>` (the TV's reported server, else the jellyfin_url option);
  `not_now` before the champion, `no_server` without a server. The champion's Open in Jellyfin link.
- A seat the host takes out can't join again that night (`gone`); the guest listener tells that guest `guest.out`.
- HA event `jamfin_addon_movienight` `{phase, jellyfin_item_id?, title?}` (via `fire_event`) on every phase change;
  champion carries the film's id and title.

## Guests (one-night links, `server/src/guest/`)
Guests without an HA account join a night through a link the host makes. They are served by a **second listener**
(add-on port 8098/tcp, enabled by default as 8098:8098) that is **not behind ingress**: it never reads
`X-Remote-User-*` or any identity header and serves nothing of the panel. The owner's public reverse proxy forwards
only `/j/` to it (plain HTTP + websockets, adding X-Forwarded-For / X-Forwarded-Proto).
- Options: `guest_base_url` (public origin, e.g. `https://night.example.com`; empty = no links; the real value is set
  in HA, never in the repo), `guest_trusted_proxy` (the proxy's address; only then is the rightmost X-Forwarded-For
  entry the client address, else the socket address). run.sh → `JAMFIN_GUEST_PORT` / `_BASE_URL` / `_TRUSTED_PROXY`;
  `startApp({guest})` starts it and exposes `app.guests` (GuestService).
- Links (`links.ts`): token = `randomBytes(32)` base64url (256 bits), in memory as a SHA-256 digest only; lookups
  compare digests with `timingSafeEqual` against every live link (no early exit). A link dies after 6 h, on
  `revokeGuestLinks(nightId)` (the host takes links back / the night ends) or when the bridge provider returns null for
  its night. ≤ 5 live links per night (the oldest goes). Logs name links `g1, g2…`, never tokens or seat cookies.
- Routes (GET only; everything else 404/405): `/j/<token>` guest page (web/guest.html; sets the seat cookie
  `jamfin_seat` = 32 random bytes, `Path=/j/<token>; HttpOnly; SameSite=Strict`, `Secure` when X-Forwarded-Proto is
  https or, without that header, the base URL is https); `/j/<token>/` → 308; `/j/<token>/art/<id>` posters of
  tonight's films only (id checked against `filmsTonight()`, bridge `artFor`, no Jellyfin URL or token anywhere;
  `?w=` 160 / 240 / 360 / 600, default 360: the grid asks 240);
  `/j/<token>/ws` websocket (Origin must be the base origin or the request's host); `/j/assets/*`, `/j/fonts/*`.
  Unknown / expired token: 404 ("over" page), night ended: 410.
- Headers on every response: CSP `default-src 'self'` (script/style/img/font 'self', connect 'self' + the base
  origin's ws(s), `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'none'`), `Referrer-Policy: no-referrer`,
  nosniff, `X-Frame-Options: DENY`, COOP/CORP same-origin, Permissions-Policy, HSTS when https.
- Limits (`limits.ts`, defaults in `DEFAULT_LIMITS`): joins 24 per address and 30 per link per 10 min; 20 unknown
  tokens per address per 10 min (then 429 for everything from it); 24 sockets per address, 40 per link; 10 messages/s
  per socket; 3000 posters/min per address; max players and joins per night come from the engine. Guests in one room
  share one address (home Wi-Fi behind the proxy), so per-address limits are sized for a full room.
- Wire (`guest/protocol.ts`): server → `guest.hello {name|null}` (name = this device already has a seat: a reload
  rejoins it), `guest.joined {name}`, `night2 {view}` (the engine's own NightView), `result`, `guest.ended`. Page →
  `guest.join {name}` (1–20 chars, control characters out; needs the seat cookie, else `cookies`), `guest.films
  {query?, start?, limit ≤ 100}` → `{films, start, total}` (title search; no limit = all; films without overview), and the player messages `night2.leave|rename|view|heartbeat|pick|unpick|vote|react`
  (validated; `night2.host.*` → `host_only`, anything else → `bad_request`; picks outside tonight → `unfit`).
- Page (`web/guest.html`, `web/src/guest/`; same tokens + fonts as the panel, no inline styles): name → lobby (players
  with pick counts, secret picks tray, tonight's film grid with search) → picks reveal / bracket → match (Vote A / B,
  voted count, countdowns) → result → champion (no Play on the TV) → "over". Heartbeat every 15 s; reconnects.
  The panel's night screens could replace these views later.

**The seam the hub implements** (`guest/bridge.ts`): `app.guests.setBridgeProvider((nightId) => bridge | null)` with
```ts
interface GuestGameBridge {
  join(name: string, seatToken: string): Promise<{ ok: true; seat: { playerId: string; name: string } } | { ok: false; code: NightErrorCode }>;
  send(seat: GuestSeat, msg: GuestClientMessage): Promise<{ ok: true; data?: unknown } | { ok: false; code: NightErrorCode }>;
  onView(seat: GuestSeat, cb: (view: NightView) => void): () => void;   // fires at once, then on every change
  filmsTonight(): Promise<NightFilmView[]>;                              // fit tonight's theme + filters
  artFor(id: string): Promise<{ body: Buffer; contentType: string } | null>;
}
```
Wired in `guest/night-bridge.ts` (GuestNight, created by app.ts when the guest listener runs; the hub calls
`hub.onNightChange` after every night push and tries `hub.nightCommand` before the room): each night gets a random
`nightId` when it opens and its links are revoked when the engine goes idle (the provider returns null then too);
`join` → `engine.join('guest:' + seatToken, 'guest', name)` (never opens a night: `no_night` when idle); `send` maps the
player messages to the engine for that seat; `onView` pushes `engine.view(seat)` deduped; `filmsTonight` = the link
owner's films (the host who made the link: linked account, else guest_user) that fit theme + filters, plus the
bracket's entries; `artFor` = the artwork proxy with that account. Panel commands (host only, `guest/protocol.ts`
GuestLinkCommand): `night2.host.guestlink` → `{url, expiresAt}` (only in the reply to the host; errors no_night,
host_only, not_linked, error = no guest address), `night2.host.guestrevoke`. `night2.host.handover` to a guest is
refused (guests never host); "Play on the TV" stays with HA users. The panel's Share-link button is the screens' part.

## Privacy (public repo)
No household names, IPs, hostnames, real film titles in code, tests, fixtures, docs or screenshots. Fixtures use an
invented "Demo Library". `tools/privacy-check.sh` (denylist file outside the repo + generic IP/token patterns)
runs before every commit and in CI. Commit author is the GitHub noreply address; commit trailer only
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Definition of done (v0.1)
All mockup screens work against the fakes; unit + UI tests green in CI; multi-arch images on GHCR; installs on the
owner's HA, links his account via the TV, browses, plays a film on the TV as him, remote works, movie night starts.
