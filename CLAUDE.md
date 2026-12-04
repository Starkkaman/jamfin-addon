# Jamfin add-on
Home Assistant add-on (ingress sidebar panel) for Jamfin, a Jellyfin client on Android TV. Node 22 + TypeScript server
(`server/`), Vite + TS web app without a UI framework (`web/`), fakes for tests (`test/fake-jellyfin/`,
`test/fake-ha/`). Spec: docs/SPEC.md. Plan: docs/PLAN.md. Map: filemap.md. Sister project with the same structure:
/home/node/project/huey (copy patterns from it).

Commands: `npm run dev` · `npm test` · `npm run lint` · `npm run build` · `tools/privacy-check.sh` (must pass).

Rules
- PUBLIC repo. No personal data ever: no real names, rooms, entity ids, IPs, hostnames, tokens, emails, real film
  titles, real-house screenshots. Fixtures use the invented "Demo Library". Run tools/privacy-check.sh before every commit.
- Git author is set per repo (noreply). Never change it; never push (the orchestrator pushes).
- Never call a real Home Assistant or Jellyfin from tests; use the fakes.
- Jellyfin tokens live only in the server's /data store: never sent to the browser, never logged, never in HA state.
- Trust X-Remote-User-* headers only from the ingress proxy (172.30.32.2); dev mode only with JAMFIN_DEV=1.
- Text ≥ 15/13/12 px, touch targets ≥ 44 px; theme tokens only (day/night) via a `data-mode` attribute.
- Update filemap.md when you add or move files.
- Commit trailer: only "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" (no session links: public repo).
