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

## Privacy (public repo)
No household names, IPs, hostnames, real film titles in code, tests, fixtures, docs or screenshots. Fixtures use an
invented "Demo Library". `tools/privacy-check.sh` (denylist file outside the repo + generic IP/token patterns)
runs before every commit and in CI. Commit author is the GitHub noreply address; commit trailer only
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Definition of done (v0.1)
All mockup screens work against the fakes; unit + UI tests green in CI; multi-arch images on GHCR; installs on the
owner's HA, links his account via the TV, browses, plays a film on the TV as him, remote works, movie night starts.
