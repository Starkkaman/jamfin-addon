# Jamfin add-on for Home Assistant

<img src="addon/logo.png" alt="Jamfin" width="250" align="right">

**Browse your Jellyfin library, play on the TV, remote and movie night, for the Jamfin app.** Jamfin is a Jellyfin
client for Android TV; this Home Assistant add-on gives it a sidebar panel. Everyone in the house browses the
library from their own phone, tablet or computer, plays things on the TV as their own Jellyfin profile, uses the
panel as a remote and runs Jamfin's movie night game. Every Home Assistant user links their own Jellyfin account.

| Library | Film | On the TV | Movie night |
|:-:|:-:|:-:|:-:|
| <img src="docs/screenshots/phone-home.png" alt="Library home on a phone: Continue watching, Next up, Recently added" width="200"> | <img src="docs/screenshots/phone-film.png" alt="A film page with Play on the TV, trailer buttons and the file's streams" width="200"> | <img src="docs/screenshots/phone-tv.png" alt="The On the TV remote: timecode, chapter scrubber, transport keys, bias light, chapters" width="200"> | <img src="docs/screenshots/phone-night.png" alt="Movie night, head to head: two films, a voting countdown and the host keys" width="200"> |

<img src="docs/screenshots/desktop.png" alt="Desktop layout in the day theme: navigation rail, library home and the TV rail on the right" width="820">

More: [media browser](docs/screenshots/phone-browser.png) · [accounts](docs/screenshots/phone-accounts.png).
All screenshots show the invented *Demo Library* used for development and tests.

## Install

[![Add the Jamfin repository to your Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/create-link/?redirect=supervisor_add_addon_repository&repository_url=https%3A%2F%2Fgithub.com%2FStarkkaman%2Fjamfin-addon)

Or by hand:

1. In Home Assistant open **Settings → Add-ons → Add-on store**.
2. **⋮ → Repositories**, add `https://github.com/Starkkaman/jamfin-addon` and close the dialog.
3. Find **Jamfin** in the store (reload the page if it isn't there yet), open it and press **Install**.
4. Press **Start**, turn on **Show in sidebar**, then open **Jamfin** from the sidebar and link your Jellyfin
   account on the **Accounts** screen.

The add-on documentation (the **Documentation** tab of the add-on, also in [addon/DOCS.md](addon/DOCS.md)) explains
linking, playing on the TV, movie night and troubleshooting.

### Requirements

- **Home Assistant OS** or a **Supervised** install (add-ons need the Supervisor). Home Assistant Container and
  Core installs can't run add-ons. A 64-bit machine: `amd64` or `aarch64`.
- The **Jamfin integration** for Home Assistant (jamfin-ha), set up with your TV. Version **0.5.0 or later**
  (Jamfin protocol **1.4**) is needed for per-person profiles on the TV and for linking accounts on the TV; older
  versions still work for browsing and the remote, with the server URL set in the add-on options.
- **Jamfin** on an Android TV.
- A **Jellyfin** server the add-on can reach on your network.
- **Quick Connect** enabled on the Jellyfin server (Dashboard → General) to link accounts through the TV or with a
  code. Without it, people link with their Jellyfin username and password.

## Features

- **A library per person.** Each Home Assistant user links their own Jellyfin account once and sees their own
  Continue watching, Next up and watched marks. Users who haven't linked see an optional guest library.
- **Media browser:** every Jellyfin library (films, shows, collections, home videos, …), sort by name, date added,
  year, rating or runtime, filters (unwatched, 4K, HDR, genre, decade), an A–Z jump bar and search across films,
  shows, episodes and people.
- **Detail pages** for films, shows, seasons and episodes: cast, the file's video / audio / subtitle streams,
  chapters, similar titles, episodes per season.
- **Play on the TV** as your own Jellyfin profile (Resume or From start). If someone else is watching, the panel says
  who and what first and only takes over the TV after you tap **Got it**.
- **Trailers** on this phone (local trailers streamed through the add-on), on the TV, or online.
- **On the TV:** a remote with the timecode, a chapter scrubber, −10 / play-pause / +30, chapter steps, Skip intro
  and friends, chapter / audio / subtitle lists and Stop; the TV's bias light (on/off, mode, brightness) when it has
  one. On a desktop the TV stays in a rail on the right.
- **Movie night, played in the add-on:** everyone picks films in secret on their own phone, the picks flip over and
  face off two at a time (votes, ties settled by a coin), and the champion plays on the TV or opens in Jellyfin.
  Friends without Home Assistant join with a one-night guest link (QR code).
- **Phone, tablet and desktop** layouts, day and night themes.

## Privacy

Everything stays on your network. The add-on talks only to your own Home Assistant (through the Supervisor) and
your own Jellyfin server.

- **Tokens stay in the add-on.** Each person's Jellyfin access token is kept in the add-on's private `/data` folder.
  It is never sent to the browser (artwork and trailers go through the add-on), never written to the log and never
  put into Home Assistant state.
- **Per-user devices.** Each linked person shows up in Jellyfin as their own device, so their sessions, progress and
  sign-outs stay separate; unlinking signs that device out of Jellyfin.
- **Ingress only.** The add-on answers only Home Assistant's ingress proxy, so it is reachable only through the
  sidebar panel, as the signed-in Home Assistant user.
- **Nothing leaves the network.** No telemetry, no external services; online trailers open only when you tap them.

## Development

See [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md): `npm ci && npm run dev` runs the whole thing against a fake
Jellyfin (the *Demo Library*) and a fake Home Assistant. Behaviour is described in [docs/SPEC.md](docs/SPEC.md).

## Licence

[MIT](LICENSE). The bundled Jost and IBM Plex Mono fonts are under the SIL Open Font License
([web/public/fonts](web/public/fonts)).
