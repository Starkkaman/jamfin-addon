# filemap

CLAUDE.md — agent rules (short)
README.md — what the add-on is, screenshots, install button + manual steps, requirements, features, privacy, licence
LICENSE — MIT
docs/SPEC.md — what the add-on is and how it works (incl. the Jamfin integration contract v1.3/v1.4/v1.5)
docs/PLAN.md — task list and status
docs/CONTRIBUTING.md — dev stack, checks, UI tests, screenshots/icons, image, privacy check
docs/screenshots/ — README screenshots (Demo Library): phone-{home,browser,film,tv,night,accounts}.png, desktop.png
docs/design/ — LOCAL ONLY (git-ignored) mockups
.gitignore — build output, .dev-data/, docs/design/
.dockerignore — Docker build context (repo root) filter
package.json — npm workspaces (server, web, test/fake-ha, test/fake-jellyfin) + root scripts (dev, test, lint, build)
tsconfig.base.json — shared TS options
eslint.config.js — flat config (typescript-eslint)
vitest.config.ts — unit tests: server/test (+ fake package tests), log level error
repository.yaml — HA add-on repository manifest
.github/workflows/ci.yml — lint, type-check, unit tests, build, privacy check (generic); UI job on ubuntu-24.04 (smoke +
                            all test/ui/*.test.mjs, failure screenshots + traces uploaded); amd64 image build (no push)
.github/workflows/release.yml — on tag v*: amd64 + aarch64 images → ghcr.io/starkkaman/jamfin-addon-<arch>:<version> + :latest

addon/ — the Supervisor add-on (slug jamfin)
  config.yaml — manifest (ingress 8099, panel mdi:filmstrip-box "Jamfin", homeassistant_api, addon_config:rw,
                options log_level / jellyfin_url? / guest_user? / guest_base_url? / guest_trusted_proxy?, GHCR image;
                ports 8098/tcp "Movie night guest links" (8098:8098, outside ingress))
  build.yaml — base image per arch
  Dockerfile — build context = repo root; stages: build (npm ci + build), deps (server prod deps), runtime (HA base + nodejs)
  run.sh — with-contenv; reads /data/options.json → JAMFIN_* env; starts node server/dist/index.js
  DOCS.md, CHANGELOG.md, translations/en.yaml — add-on store texts
  icon.png (128), logo.png (250×100) — drawn by tools/make-icons.mjs

server/ — Node 22 + TS (ws)
  src/index.ts — entry: env (JAMFIN_HA_URL/JAMFIN_HA_TOKEN or Supervisor, JAMFIN_DEV, JAMFIN_DEV_USER, JAMFIN_JELLYFIN_URL)
  src/app.ts — HTTP: static web/dist, /api/ws (hub), /art (artwork), /api/me, /api/health, /api/library/* (501 stubs),
               /api/accounts (accounts.ts); wires HA registry → Jamfin TVs, states → hub, jamfin_event → jamfinEvents
               (+ 'link_account' for {event: link_account, result, profile, requester})
  src/app.ts — HTTP: static web/dist, /api/ws (hub), /art (artwork), /api/me, /api/health, /api/library/* +
               /api/trailer/* (library-http.ts);
               wires HA registry → Jamfin TVs, states → hub, jamfin_event / link_account → jamfinEvents
  src/ingress.ts — proxy-only guard (172.30.32.2; loopback only for /api/health; dev = anyone), ingress path prefix
  src/user.ts — HA user from X-Remote-User-* (proxy only; dev: ?as= / default), HaUsers (config/auth/list, cached,
                refresh on unknown ids), admin flag, display name
  src/ha.ts — HA websocket client (auth, reconnect with backoff, subscribeEvents/subscribeEntities, callService with
              return_response, registries, users; HaError with translation key + placeholders)
  src/ha-types.ts — HA reply shapes (type-only)
  src/jamfin.ts — Jamfin device discovery (entity registry, platform jamfin: media_player + siblings by device_id, keyed
                  `<domain>.<key>`), features (v1.4 attrs on the media player, else the profile sensor; bias), attribute
                  helpers, joinUrlOf, serverUrlOf
  src/tv-state.ts — browser TvState per TV (power, Jamfin open, transport, item + /art poster, position/updatedAt,
                    chapters, audio/subtitles from selects, segment, profiles, film colour, bias, night; no join_url,
                    no server URL) + Throttle (pushes ≤ 4/s)
  src/tv.ts — TvControl: tv.* commands → jamfin.play_item (profile = linked/guest Jellyfin id, force, trailer; v1.3 and
              needs_profiles fallback), media_player transport, jamfin.seek, chapter/skip buttons, select options,
              jamfin.set_bias; integration error mapping (busy, not_in_foreground, offline, no_trailer)
  src/movienight.ts — night state normaliser (no join_url) + night.* commands (start as host profile, control only for
                      admins / the host, trailer, join → URL + name + stable colour to the asker only)
  src/tv-protocol.ts — TV / movie night wire types (re-exported by protocol.ts)
  src/jellyfin.ts — Jellyfin REST client: per-HA-user MediaBrowser header (DeviceId jfha-<hash>), views/items/search/
                    resume/next up/detail/similar/seasons/episodes/trailers/playback info/images, Quick Connect,
                    AuthenticateByName, users/me; timeouts + JellyfinError kinds
  src/artwork.ts — /art/<itemId>/<type>?w=&tag= proxy: width buckets, memory LRU (bytes), disk cache (size-capped,
                   /data/cache), in-flight dedupe
  src/accounts.ts — account.* commands + /api/accounts: status, list (admins), link via the TV (Quick Connect +
                    jamfin.link_account → result event → poll → authenticate), with a code (5 min), with a password;
                    cancel, unlink / unlinkOther (revokes via Sessions/Logout), guest (guest_user option, admins);
                    account.progress pushes; never a token/password in replies or logs
  src/library.ts — library API logic per HA user (own Jellyfin account, else the guest account, else 403 not_linked):
                   views (kind + count), items (sort name/added/year/rating/runtime, filters unwatched/watched/
                   favorite/inprogress/4k/hdr — HDR filtered on the video stream —, genre, decade, tag, letter, paging),
                   letters (# + A–Z with items), search (films/shows/episodes/people), home (resume, next up, latest per
                   library, collections), detail (people, streams, chapters, trailers, seasons/episodes/children,
                   similar), played toggle; 30 s per-Jellyfin-user cache for home/views/letters, busted on played
  src/library-http.ts — /api/library/* routes + error mapping; TrailerProxy: /api/trailer/<id> streams a local trailer
                        (static file with Range passthrough, or a progressive mp4 transcode for mkv/HEVC etc.; token
                        in the Authorization header only; whitelisted response headers)
  src/library-media.ts — media stream labels (audio "English · DTS-HD MA 5.1", subtitles, video "4K · HDR10 · HEVC")
  src/library-types.ts — library REST wire types (re-exported by protocol.ts); image URLs = relative art/... paths
  src/store.ts — /data/accounts.json (0600, {haUserId → account}, guest under "@guest") + /data/settings.json
                 (TV choice per user); atomic serialised writes; publicAccount() without token
  src/hub.ts — /api/ws per browser: hello, TV state + TV list (off/on/playing) pushes (throttled ≤ 4/s, deduped), tv.select (per user, broadcast
               before disk), tv.* → TvControl, night.* → MovieNight, stubs (account.*); night2.* → NightRoom (own view pushed per browser);
               hooks onNightChange / nightCommand (guest links, set by app.ts)
  src/night/ — movie night in the add-on (docs/SPEC.md "Movie night (add-on game)"):
    protocol.ts — night2 wire types (NightView, night2.* messages; re-exported by protocol.ts)
    rules.ts — constants (players, timers, picks), revealMs, cleanName, RNG (shuffle, seeded)
    ratings.ts — age ladder G/PG/PG-13/R/NC-17 + rating label → age (US/UK/DE/FR/NL/bare ages)
    filters.ts — FilmLite, ThemeFilter, fits, host filters (applyFilters, combine), filmView
    themes.ts — Anything + genre (+ Categories later) themes, tabs, search, Random (≥ 8 films)
    bracket.ts — entries (merge duplicates), seed (byes, same-picker swaps), play order, round names, decide, coin
    engine.ts — NightEngine state machine (injectable clock/timers/RNG): players, away/drop, picks, start, votes,
                countdowns (results/coin/next/open), tie, champion, host controls, per-seat secret view, phase events
    room.ts — NightRoom: night2.* commands for HA users, films from the viewer's Jellyfin (cached 60 s), error texts,
              HA event jamfin_addon_movienight via fire_event
  src/protocol.ts — wire types (type-only; the web app imports them)
  src/log.ts — levelled logger (JAMFIN_LOG_LEVEL)
  src/version.ts — version from server/package.json
  src/guest/ — movie night guest links: a second listener (port 8098) outside ingress (no X-Remote-User trust)
    bridge.ts — the seam: GuestGameBridge (join / send / onView / filmsTonight / artFor), GuestBridgeProvider,
                GUEST_MESSAGE_TYPES (player messages guests may send)
    links.ts — GuestLinks: 256-bit base64url tokens (digest only, in memory), 6 h expiry, revoke, constant-time find
    limits.ts — RateLimiter (sliding window), clientAddress (X-Forwarded-For only from guest_trusted_proxy), viaHttps
    server.ts — startGuestServer → GuestService (createGuestLink, revokeGuestLinks, setBridgeProvider): /j/<token>
                page + seat cookie, /j/<token>/art/<id> (tonight's films only), /j/<token>/ws, /j/assets|fonts,
                security headers (CSP, no-referrer, frame-ancestors none), join / token / socket / message limits
    protocol.ts — guest page ⇄ listener wire types (guest.* + the engine's night2 view); GuestLinkCommand /
                  GuestLinkReply (panel: night2.host.guestlink / guestrevoke)
    night-bridge.ts — GuestNight: the bridge over the night engine (night ids, guest seats `guest:<key>`, owner's
                      films that fit + bracket entries, posters via artwork, host-only link commands, no guest hosts,
                      links revoked when the night ends); hooked into hub.onNightChange / hub.nightCommand by app.ts
  test/ — vitest: helpers.ts (fake stack on spare ports, link()), ingress, user (admin lookup), store (atomicity),
          jellyfin (vs the fake), artwork (cache + proxy), jamfin (discovery + state), hub (hello, push, commands,
          join_url, no token leak, two TVs), ha (client vs the fake HA), accounts (every link flow + result, cancel,
          unlink revoking, admin gating, guest, /api/accounts, no secrets in replies/pushes/logs)
          join_url, no token leak, two TVs), ha (client vs the fake HA), library (every endpoint vs the fake: guest vs
          not_linked, filters/sort mapping, letters, played busting the cache, trailer Range/transcode, no token leak),
          library-media (labels, browse query mapping, item mapping)
          jellyfin (vs the fake), artwork (cache + proxy), jamfin (discovery + features), hub (hello, push, commands,
          no token leak, two TVs), ha (client vs the fake HA), tv-state (normaliser + throttle), tv (every command's
          service call, busy, v1.3 fallback, bias, throttled pushes), movienight (start/control/permission/phases,
          join URL only to the asker: not in broadcasts, logs or /data)
  test/night/ — fakes.ts (FakeTime timers, Demo Film), bracket (sizes 2–60, byes, merge, same-picker property),
                filters (ratings, filters, themes), engine (players, away/drop, secrecy property, picks, auto start,
                votes → results/next/open, tie → coin, host controls, phase events), hub (night2 via the websocket:
                lobby push, films/themes, secret picks, not_linked, fire_event), scale (~900 films: stale film list
                answers at once + one refresh, guests' tonight list once per engine change)
  test/guest-night.test.ts — GuestNight over the real engine (host-only links, seats, films, handover, revoke)
  test/guest.test.ts — guest listener: tokens (entropy, expiry, revoke, constant-time path), limits + trusted proxy,
                       no ingress trust, poster allow-list, headers, seats over ws (reload keeps the seat), no tokens in
                       logs, a room of guests on one address, film pages + ?w= poster sizes; guest-fake.ts — FakeBridge (in-memory night, Demo films) also used by test/ui/guest-stack.ts

web/ — Vite + TS, no framework (base './' for ingress)
  index.html — #app host; src/main.ts — entry: theme, routes (registerRoute), websocket, shell, desktop TV rail
  src/app.css — night Hi-Fi / day tokens (data-mode), shell (top bar, TV strip, bottom nav; ≥ 1024 px: left rail +
                content + right "On the TV" rail), cards, browser, detail, trailer
  src/router.ts — hash router (#/<name>/<arg>?<query>), registerRoute, View (title/back/strip/nav, update in place)
  src/shell.ts — app shell: user chip (linked / guest / link), TV strip (→ #/tv), busy alert slot, nav, desktop rails;
                 setTvRail() for task B
  src/ws.ts — /api/ws client: hello, account.status, TV pushes, reconnect, request() → result, refreshAccount()
  src/api.ts — /api/library/* REST helper (relative URLs, dev ?as= passthrough), friendly error lines
  src/play.ts — tv.play + the busy alert (follows session.tv; Got it → only the next play sends force: true),
                "Starting on <TV>…" button state, showLine() (error lines role=alert / quiet lines)
  src/theme.ts — day / night: auto (prefers-color-scheme) + setting (localStorage), themeControl()
  src/menu.ts — popover menu (sort, genre, decade; optional state line + dot per option); src/components.ts — cards, rows, sections, not-linked card
  src/dom.ts, src/format.ts, src/icons.ts — helpers, clocks / runtimes / meta, inline icons
  src/views/home.ts — #/ Continue watching, Next up, Recently added per library, Collections, libraries
  src/views/browse.ts — #/browse/:viewId media browser (tabs, search, sort, filters, A–Z rail, infinite scroll; state
                        in the URL)
  src/views/item.ts — #/item/:id film / series (seasons → episodes) / season / episode / collection detail
  src/views/trailer.ts — #/trailer/:itemId?t= trailer player (<video> → api/trailer/<id>), more trailers
  src/views/search.ts — #/search?q= grouped results
  src/views/tv.ts — #/tv On the TV remote: header, readout (extrapolated), chapter-tick scrubber (seek on release),
                   transport, Skip <segment>, bias block (only when available), Chapters / Audio / Subtitles lists,
                   Stop (inline confirm for someone else's playback); idle card; phone = one screen (list scrolls inside) unless too short
  src/views/night.ts — #/night movie night in the add-on (night2.*; the TV is never driven during the game): the
                       latest NightView + heartbeat at module level, screen by phase (idle → open the lobby; lobby:
                       your next step first (Pick films (n of m) / Your picks are in), settings as one summary row →
                       settings sheet (theme, rating, unwatched, length, picks), players with pick dots, Start / Invite
                       / End, join with the HA name), the panel's nightHost (Play on the TV + Open in Jellyfin via
                       night2.jellyfin); #/night/pick = the film browser
  src/night.css — movie night screens (gold fills, --mn-ink text, reveal flip + coin flip, reduced-motion fallbacks)
  src/night/core.ts — shared by panel + guest page: the nightHost seam (request, posters, trailers, champion extras),
                     countdown clock + tick, nightSend, patch, twoTap, say, error texts, tints (no panel-only imports)
  src/night/parts.ts — shared: poster art (tinted stand-in), player rows, bracket, theme sheet, toast, settings summary
  src/night/browser.ts — #/night/pick film browser: night2.films grid + search, Pick / Picked, picks tray chips
  src/night/invite.ts — host's Invite a guest sheet: night2.host.guestlink → QR (qrcode-generator, drawn as SVG),
                        the link with Copy, "works tonight only · ends <time>"
  src/night/game.ts — bracket (picks flip over, then the bracket), match (votes, Results in, result, tie + coin
                      flip, host strip Show now / Flip now / End), champion (path, nightHost champion extras, New
                      night); used by the panel and the guest page
  src/views/accounts.ts — #/accounts status card, link via the TV (account.progress pushes + countdown), code and
                          password fallbacks (password field cleared), unlink with confirmation, admin list + guest,
                          theme setting
  src/remote.ts — shared remote helpers: position now, labels, bias words, send() with a quiet error line,
                  ownPlayback / stopQuestion (Stop asks first for someone else's playback)
  src/tvrail.ts — desktop right rail via setTvRail (compact remote: art, progress, −10 / play / +30, pickers, bias;
                  nothing playing: the viewer's Continue watching, ≤ 6 rows with a play key)
  src/tvpicker.ts — TV picker (2+ TVs): "ON <TV>" header button (rail + On the TV) → list of TVs with off / on /
                   playing → tv.select
  src/types.ts — wire types re-exported from server/src/protocol.ts
  public/fonts/ — Jost + IBM Plex Mono woff2 with OFL licence files (bundled, no CDN)
  vite.config.ts — two entries (index.html, guest.html); dev server on 127.0.0.1, proxy /api (+ws) and /art → server
  guest.html — movie night guest page (served at /j/<token> by server/src/guest; assets resolve to /j/assets)
  src/guest/ — main.ts (websocket /j/<token>/ws, state, actions, heartbeat, nightHost for guests), views.ts (name,
               lobby + film grid: pages of 60 as it scrolls, cards made once, picks shown at once; then the panel's game screens from night/game.ts without host/trailer/Play/Jellyfin,
               taken out, over), guest.css (g-* classes)

test/fake-jellyfin/ — fake Jellyfin for dev and tests
  src/library.ts — invented "Demo Library": 43 films (one starts with a digit), 2 shows (seasons, episodes), 3
                   collections, users Ada + Bram + Guest, resume points, invented people + studios, chapters, media
                   streams (4K/HDR10/Dolby Vision, DTS-HD MA/TrueHD Atmos/AAC, subtitles), local trailers (mp4 + mkv),
                   remote trailer URLs; extraFilms option = generated scale films (invented numbered titles)
  src/media.ts — generated PNGs (per-item colour; padPng = real poster sizes) and trailer byte blobs (MP4/WebM/MKV)
  src/server.ts — HTTP API subset: auth (MediaBrowser header, recorded), System/Info/Public, AuthenticateByName,
                  Quick Connect, Users/Me, UserViews, Items (filters/sort/paging/search), Resume, NextUp, Seasons,
                  Episodes, item, Similar, LocalTrailers, PlaybackInfo, images, /Videos/<id>/stream with Range,
                  Sessions/Logout + DELETE /Devices (token revocation); hooks quickConnectEnabled, tokenValid,
                  issuedTokens, expireQuickConnect; test hook POST /__fake/quickconnect/authorize
                  Episodes, item (detail fields: People/Studios/Chapters/MediaStreams/MediaSources),
                  Similar, LocalTrailers, PlaybackInfo, Items/Latest, Persons, UserPlayedItems (POST/DELETE), images
                  (items + people), /Videos/<id>/stream (static, Range) and stream.mp4 (transcode);
                  test hook POST /__fake/quickconnect/authorize
  src/main.ts — standalone runner for npm run dev; scale runs: FAKE_JELLYFIN_FILMS, FAKE_JELLYFIN_REAL_IMAGES=1 (about
                0.2 byte/px, 1000 × 1500 originals), FAKE_JELLYFIN_IMAGE_MS, FAKE_JELLYFIN_ITEMS_MS (per 100 items)

test/fake-ha/ — fake Home Assistant for dev and tests
  src/fixture.ts — invented "Demo Home": HA users (Ada owner/admin, Bram, Cleo, Supervisor), 1–2 Jamfin TVs with
                   v1.3 entities (+ v1.4 profiles/active_profile/server, optional v1.5 bias), one non-Jamfin light
  src/server.ts — fake HA websocket: auth, get_states, subscribe_events, fire_event, registries, config/auth/list, call_service
                  (return_response) for jamfin play_item (profile/force → busy_other_profile), seek, browse,
                  start_movie_night, movienight_control/trailer, link_account (returns {status: prompted, timeout_s};
                  the simulated TV answers `linkResult` as a flat jamfin_event; approved authorizes the Quick Connect
                  code in the fake Jellyfin as that profile),
                  set_bias; media_player/select/button; hooks failService, authListFails, dropClients, addEntity
                  (return_response) for jamfin play_item (profile/force → command_busy_other_profile, trailer →
                  command_no_trailer), seek (+ chapter), browse, start_movie_night (host profile), movienight_control
                  (lobby → reveal → match → champion, end), movienight_trailer, link_account (→ jamfin_event after a
                  simulated OK), set_bias; media_player transport (position moves), select (chapter seeks), buttons
                  (chapters, skip segment, go home); hooks failService, authListFails, dropClients, addEntity
  src/ingress.ts — ingress simulation: requests/websockets from the proxy address with X-Remote-User-* headers
  src/main.ts — standalone runner for npm run dev (Demo Library titles/trailers; FAKE_HA_LAUNCH=1 → can_launch;
                FAKE_HA_CONTROL=1: POST /__fake/control patches entities, sets the TV's link answer, delays or fails a
                service, for UI tests); hook serviceDelay (slow plays)

test/ui/ — Playwright UI tests (run: pw-node --test --test-concurrency=1 test/ui/*.test.mjs)
  guest-stack.ts — guest listener + fake bridge on JAMFIN_UI_PORT_BASE+98 (control +97) over a built web dir
  night-e2e.test.mjs — a whole night on the real engine + the real guest listener: host + HA user + guest link, take
                       out, secrecy (DOM + websocket frames), reload, away, reconnect, tie → coin, champion (play_item,
                       Open in Jellyfin), revoke
  guest.test.mjs — guest page smoke: name → picks → reload keeps the seat → vote → champion (no Play) → over, no CSP errors
  stack.mjs — fake Jellyfin + fake HA + server (dev) + Vite on JAMFIN_UI_PORT_BASE (19000); page(as), link(), command(),
              fakeHa() (test control), authorizeCode(); startStack({env}) e.g. FAKE_HA_BIAS / JAMFIN_GUEST_USER;
              launchBrowser(): Chromium; with JAMFIN_UI_ARTIFACTS=<dir> failed tests leave screenshots + traces
  library.test.mjs — shell, home, browser (tabs/sort/filters/A–Z/paging/URL), detail, busy alert, trailer 206,
                     overflow 360/390/411/1280, text ≥ 12 px / targets ≥ 44 px, day / night
  remote.test.mjs — On the TV (transport, scrubber seek, chapters/audio/subs, skip, bias, stop/idle), desktop rail,
                    layout rules for the B screens, 360×720 fit
  night.test.mjs — movie night: happy path against an in-test NightView fixture (websocket routed; tie + coin,
                   theme change toast, 1280 / day), join with the HA name, Invite a guest (QR, Copy) + take a guest out, a whole night on the real engine
                   (two players, auto start, coin flip, champion → Play on the TV); layout rules per screen
  fixes.test.mjs — 0.1.4 fixes: remote taps, readout / chapter keys, slow play "Starting on", busy alert lifetime +
                   single force, film page while the TV plays it, notes vs error lines (1.3 + guest stack), strip copy
                   (can_launch), titles, contrast, rail column, A–Z width, chip fade
  ux.test.mjs — 0.1.5: Stop confirm (other profile / guest, wording, 6 s + TV-change cancel, 390/768/1280 day/night),
                rail Continue watching (rows, detail link, play key, hidden while playing / for guests);
                JAMFIN_UX_SHOTS=<dir> saves screenshots
  ux2.test.mjs — 0.1.6: TV picker with two TVs (rail + phone header, states, tv.select, play / busy alert follow,
                 Escape, sizes day / night), unstarted series "Play S1 · E1" (play flow, busy alert, started keeps next up)
  accounts.test.mjs — link via the TV (declined / timeout / waiting + cancel / approved), code, password (cleared),
                      unlink, admin list + guest section

tools/dev.mjs — npm run dev: fake Jellyfin + fake HA + server (tsx watch) + Vite
tools/smoke.mjs — dev stack smoke test (spare ports; health, Vite shell, hello through the Vite proxy)
tools/make-icons.mjs — draws addon/icon.png + logo.png in Chromium (film frame + play mark, Jost)
tools/screenshots.mjs — README screenshots from the UI stack (own PNG encoder, 6-bit channels, ≤ 300 KB each)
tools/privacy-check.sh — denylist (~/.config/jamfin-addon-privacy/denylist.txt) + generic pattern scan of tree and history
