# Jamfin add-on — plan

Status: todo / doing / done. Tiers per crew-flow.

1. **Scaffold + server core** (careful) — doing
   Copy the proven skeleton from the Huey add-on (/home/node/project/huey: npm workspaces, eslint, vitest, Vite,
   tools/privacy-check.sh, tools/dev.mjs, CI + release workflows on Node 24 actions, Dockerfile multi-stage, run.sh
   with-contenv, ingress filter, HA WS client) and adapt. Add ingress user identity, accounts store, Jellyfin client,
   artwork proxy, fake Jellyfin + fake HA (jamfin v1.3 + v1.4 entities/actions), /api/ws hub skeleton.
2. **Library API** (careful) — views, items with filters/sort/paging, search, resume, next up, detail (film, show,
   season, episode), collections, A–Z index, trailers (local stream with Range; remote list).
3. **TV + movie night + bias** (careful) — tv.ts over the integration, busy-other-profile flow, now-playing state
   push, movie night mirror + commands, bias (if exposed).
4. **Accounts** (careful) — link via TV (Quick Connect + link_account), code fallback, password fallback, guest
   view, admin unlink; per-user DeviceId.
5. **Web app A** (careful) — shell (header, bottom nav / desktop rail), Library home, Media browser, Film, Trailer
   player, search.
6. **Web app B** (careful) — On the TV, Movie night (setup + live), Accounts + linking, desktop 3-column layout,
   day/night theme.
7. **Packaging + docs** (medium) — README with Demo screenshots + install button, DOCS.md, CHANGELOG, icon/logo,
   GHCR release.
8. **Install + real test** (orchestrator) — on the owner's HA; link via the TV; then remove the jam-jamfin card from
   the Living tab.
