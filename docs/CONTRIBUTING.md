# Contributing to the Jamfin add-on

Thanks for helping. This is a public repository: please read the privacy rules below before your first commit.

## Setup

Requirements: Node 22 and npm. Everything runs against a **fake Jellyfin** (`test/fake-jellyfin/`) serving the
invented *Demo Library* (films, shows, collections, users Ada / Bram / Guest, Quick Connect, tiny trailers) and a
**fake Home Assistant** (`test/fake-ha/`, the *Demo Home*: HA users Ada / Bram / Cleo and a "Demo TV" with the
Jamfin integration's entities and actions). Never point development or tests at a real Home Assistant or Jellyfin.

```sh
npm ci
npm run dev
```

`npm run dev` (tools/dev.mjs) starts the fake Jellyfin (port 8096), the fake HA (8124), the server with `tsx watch`
(8099) and Vite (http://127.0.0.1:5173). Override ports with `FAKE_JELLYFIN_PORT`, `FAKE_HA_PORT`, `JAMFIN_PORT`,
`JAMFIN_VITE_PORT`. Dev mode (`JAMFIN_DEV=1`) accepts any client; the Home Assistant user is the demo admin Ada, or
`?as=<HA user id>`. Fake HA switches: `FAKE_HA_TVS=2` (two TVs), `FAKE_HA_V13=1` (Jamfin protocol 1.3 only),
`FAKE_HA_BIAS=1` (a bias light). Dev data goes to `.dev-data/` (git-ignored). Demo passwords are `demo-<name>`.

Layout: `server/` (Node + TypeScript, only `ws` at runtime), `web/` (Vite + TypeScript, no UI framework), `addon/`
(the add-on: config, Dockerfile, run.sh, docs, icon/logo), `test/` (fakes and UI tests), `tools/`. See
[filemap.md](../filemap.md) for every file and [SPEC.md](SPEC.md) for behaviour and the Jamfin integration contract.

## Checks

```sh
npm run lint     # eslint + TypeScript type-check (server, server tests, web, fakes)
npm test         # vitest: server units + end to end against the fakes
npm run build    # server/dist + web/dist
```

**UI tests** use Playwright with Chromium against the dev stack (fakes + server + Vite on spare ports):

```sh
npm install --no-save playwright && npx playwright install chromium   # once, if you don't have Playwright
node --test --test-concurrency=1 test/ui/*.test.mjs
```

`node test/ui/stack.mjs` keeps that stack running (Ada and Bram linked) for poking at by hand. With
`JAMFIN_UI_ARTIFACTS=<dir>` a failed test leaves a screenshot of each open page and a Playwright trace
(`npx playwright show-trace <file>`) in that folder; CI uploads it.

**Screenshots** for the README: `node tools/screenshots.mjs` (needs Playwright too) starts the stack and rewrites
`docs/screenshots/*.png`. Check them by eye and keep each under 300 KB. The icon and logo come from
`node tools/make-icons.mjs`.

**Add-on image:** `docker build -f addon/Dockerfile .` from the repository root (amd64 by default; see the comment at
the top of the Dockerfile). Releases are built by `.github/workflows/release.yml` from a `v*` tag that matches
`version` in `addon/config.yaml`; it pushes `ghcr.io/starkkaman/jamfin-addon-<arch>` for amd64 and aarch64.

CI (`.github/workflows/ci.yml`) runs lint, type-check, unit tests, build, the privacy check, the UI tests and an
amd64 image build on every push and pull request.

## Privacy check

No personal data in the repository, ever: no real names, room names, entity ids, IP addresses, hostnames, tokens,
emails, real film titles or screenshots of a real library or home. Fixtures, docs and screenshots use the Demo
Library and the Demo Home only.

```sh
tools/privacy-check.sh
```

It scans the working tree and the **full git history** for generic patterns (private IPv4 addresses, email
addresses, `access_token` / `password` literals, JWT-like tokens) and, if present, a private denylist kept outside
the repository (`~/.config/jamfin-addon-privacy/denylist.txt`, one word per line, or set `JAMFIN_DENYLIST`). Run it
before every commit; CI runs the generic part. A history finding means the commit has to be rewritten before it is
pushed.

## Pull requests

- Keep changes focused; update `filemap.md` when you add or move files.
- Match the existing look: theme tokens only (day/night via `data-mode`), text ≥ 15 / 13 / 12 px, touch targets
  ≥ 44 px.
- Jellyfin tokens never leave the server: not to the browser, not to the log, not into Home Assistant state.
- Add or update tests for behaviour changes.
