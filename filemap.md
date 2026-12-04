# filemap

CLAUDE.md — agent rules (short)
README.md — what Jamfin (the add-on) is, status, dev, privacy, licence (stub until task 7)
LICENSE — MIT
docs/SPEC.md — what the add-on is and how it works (incl. the Jamfin integration contract v1.3/v1.4/v1.5)
docs/PLAN.md — task list and status
docs/design/ — LOCAL ONLY (git-ignored) mockups
.gitignore — build output, .dev-data/, docs/design/
.dockerignore — Docker build context (repo root) filter
package.json — npm workspaces (server, web, test/fake-ha, test/fake-jellyfin) + root scripts (dev, test, lint, build)
tsconfig.base.json — shared TS options
eslint.config.js — flat config (typescript-eslint)
vitest.config.ts — unit tests: server/test (+ fake package tests), log level error
repository.yaml — HA add-on repository manifest
.github/workflows/ci.yml — lint, type-check, unit tests, build, privacy check; dev stack smoke (ubuntu-24.04, Playwright
                            installed for the UI tests to come); amd64 image build (no push)
.github/workflows/release.yml — on tag v*: amd64 + aarch64 images → ghcr.io/starkkaman/jamfin-addon-<arch>:<version> + :latest

addon/ — the Supervisor add-on (slug jamfin)
  config.yaml — manifest (ingress 8099, panel mdi:filmstrip-box "Jamfin", homeassistant_api, addon_config:rw,
                options log_level / jellyfin_url? / guest_user?, GHCR image)
  build.yaml — base image per arch
  Dockerfile — build context = repo root; stages: build (npm ci + build), deps (server prod deps), runtime (HA base + nodejs)
  run.sh — with-contenv; reads /data/options.json → JAMFIN_* env; starts node server/dist/index.js
  DOCS.md, CHANGELOG.md, translations/en.yaml — add-on store texts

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
                  `<domain>.<key>`), TvState normalisation (no join_url, no server URL), joinUrlOf, serverUrlOf, features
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
  src/hub.ts — /api/ws per browser: hello, TV state push (deduped), tv.select (per user, broadcast before disk),
               tv.command passthrough (play/pause/play_pause/stop/seek), movienight.joinUrl (asker only), stubs
  src/protocol.ts — wire types (type-only; the web app imports them)
  src/log.ts — levelled logger (JAMFIN_LOG_LEVEL)
  src/version.ts — version from server/package.json
  test/ — vitest: helpers.ts (fake stack on spare ports, link()), ingress, user (admin lookup), store (atomicity),
          jellyfin (vs the fake), artwork (cache + proxy), jamfin (discovery + state), hub (hello, push, commands,
          join_url, no token leak, two TVs), ha (client vs the fake HA), accounts (every link flow + result, cancel,
          unlink revoking, admin gating, guest, /api/accounts, no secrets in replies/pushes/logs)
          join_url, no token leak, two TVs), ha (client vs the fake HA), library (every endpoint vs the fake: guest vs
          not_linked, filters/sort mapping, letters, played busting the cache, trailer Range/transcode, no token leak),
          library-media (labels, browse query mapping, item mapping)

web/ — Vite + TS, no framework (base './' for ingress)
  index.html, src/main.ts, src/app.css — shell page: connects to /api/ws and prints the hello (real UI: tasks 5/6)
  src/types.ts — wire types re-exported from server/src/protocol.ts
  vite.config.ts — dev server on 127.0.0.1, proxy /api (+ws) and /art → server

test/fake-jellyfin/ — fake Jellyfin for dev and tests
  src/library.ts — invented "Demo Library": 43 films (one starts with a digit), 2 shows (seasons, episodes), 3
                   collections, users Ada + Bram + Guest, resume points, invented people + studios, chapters, media
                   streams (4K/HDR10/Dolby Vision, DTS-HD MA/TrueHD Atmos/AAC, subtitles), local trailers (mp4 + mkv),
                   remote trailer URLs
  src/media.ts — generated PNGs (per-item colour) and trailer byte blobs (MP4/WebM/MKV headers)
  src/server.ts — HTTP API subset: auth (MediaBrowser header, recorded), System/Info/Public, AuthenticateByName,
                  Quick Connect, Users/Me, UserViews, Items (filters/sort/paging/search), Resume, NextUp, Seasons,
                  Episodes, item, Similar, LocalTrailers, PlaybackInfo, images, /Videos/<id>/stream with Range,
                  Sessions/Logout + DELETE /Devices (token revocation); hooks quickConnectEnabled, tokenValid,
                  issuedTokens, expireQuickConnect; test hook POST /__fake/quickconnect/authorize
                  Episodes, item (detail fields: People/Studios/Chapters/MediaStreams/MediaSources),
                  Similar, LocalTrailers, PlaybackInfo, Items/Latest, Persons, UserPlayedItems (POST/DELETE), images
                  (items + people), /Videos/<id>/stream (static, Range) and stream.mp4 (transcode);
                  test hook POST /__fake/quickconnect/authorize
  src/main.ts — standalone runner for npm run dev

test/fake-ha/ — fake Home Assistant for dev and tests
  src/fixture.ts — invented "Demo Home": HA users (Ada owner/admin, Bram, Cleo, Supervisor), 1–2 Jamfin TVs with
                   v1.3 entities (+ v1.4 profiles/active_profile/server, optional v1.5 bias), one non-Jamfin light
  src/server.ts — fake HA websocket: auth, get_states, subscribe_events, registries, config/auth/list, call_service
                  (return_response) for jamfin play_item (profile/force → busy_other_profile), seek, browse,
                  start_movie_night, movienight_control/trailer, link_account (returns {status: prompted, timeout_s};
                  the simulated TV answers `linkResult` as a flat jamfin_event; approved authorizes the Quick Connect
                  code in the fake Jellyfin as that profile),
                  set_bias; media_player/select/button; hooks failService, authListFails, dropClients, addEntity
  src/ingress.ts — ingress simulation: requests/websockets from the proxy address with X-Remote-User-* headers
  src/main.ts — standalone runner for npm run dev

tools/dev.mjs — npm run dev: fake Jellyfin + fake HA + server (tsx watch) + Vite
tools/smoke.mjs — dev stack smoke test (spare ports; health, Vite shell, hello through the Vite proxy)
tools/privacy-check.sh — denylist (~/.config/jamfin-addon-privacy/denylist.txt) + generic pattern scan of tree and history
