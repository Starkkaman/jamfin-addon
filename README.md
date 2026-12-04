# Jamfin add-on for Home Assistant

A Home Assistant add-on with its own sidebar panel for **Jamfin**, a Jellyfin client for Android TV: browse the
Jellyfin library from any phone, tablet or computer, play things on the TV as your own Jellyfin profile, use the
panel as a remote and run Jamfin's movie night. Every Home Assistant user links their own Jellyfin account.

**Status:** in development (v0.1.0 not released yet). See [docs/SPEC.md](docs/SPEC.md) and [docs/PLAN.md](docs/PLAN.md).

## Requirements

- Home Assistant with the Supervisor (add-ons).
- The Jamfin integration (jamfin-ha) with a Jamfin TV.
- A Jellyfin server.

## Privacy

Jellyfin access tokens stay inside the add-on's `/data` folder: never sent to the browser, never logged, never put
into Home Assistant state. The add-on only answers Home Assistant's ingress proxy.

## Development

```sh
npm ci
npm run dev    # fake Jellyfin ("Demo Library") + fake HA + server + Vite on http://127.0.0.1:5173
npm test
npm run lint
npm run build
tools/privacy-check.sh
```

In dev mode (`JAMFIN_DEV=1`, set by `npm run dev`) the server accepts any client; the Home Assistant user is the demo
admin, or `?as=<HA user id>`.

## Licence

MIT
