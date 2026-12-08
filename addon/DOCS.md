# Jamfin

A sidebar panel for **Jamfin**, the Jellyfin client for Android TV. Browse your Jellyfin library from any phone,
tablet or computer signed in to Home Assistant, play things on the TV as your own Jellyfin profile, use the panel as
a remote and run Jamfin's movie night.

## Requirements

- The **Jamfin** integration for Home Assistant (jamfin-ha), set up with your TV. Version 0.5.0 or later (Jamfin
  protocol 1.4) adds per-person profiles on the TV, linking accounts on the TV and the server address; with older
  versions set **Jellyfin server URL** below.
- **Jamfin** on an Android TV and a **Jellyfin** server the add-on can reach.
- **Quick Connect** turned on in Jellyfin (Dashboard → General → Quick Connect) for linking through the TV or with a
  code.

## First run

1. Press **Start**, turn on **Show in sidebar** on the add-on's Info tab, then open **Jamfin** from the sidebar.
2. Open **Accounts** and link your Jellyfin account (below). Everyone in Home Assistant does this once, on their own
   device, signed in as themselves.
3. Optional, for admins: set **Guest Jellyfin user** and link it (below) so people who haven't linked yet still see
   a library.

## Options

- **Log level**: how much the add-on writes to its log (`info` by default; `debug` when troubleshooting).
- **Jellyfin server URL** (optional): only needed when the integration doesn't report the server (Jamfin protocol
  before 1.4), or to override it, for example `http://<server address>:8096`.
- **Guest Jellyfin user** (optional): the Jellyfin user whose library people see before they link their own account.
- **Movie night guest address** (optional): the public https address your reverse proxy serves the add-on's guest
  port on, for example `https://night.example.com`. Empty = no guest links.
- **Guest proxy address** (optional): the address your reverse proxy connects from; only then does the add-on take
  the guest's own address from `X-Forwarded-For` (for the join limits).

## Linking your account

Open **Accounts**. Linking connects *your* Home Assistant user to *your* Jellyfin user; nobody else's panel can use
it. There are three ways:

- **Via the TV** (Jamfin protocol 1.4): pick your profile. The TV shows a prompt asking to link your Home Assistant
  user to that profile, with **Cancel** selected first; move to **Link** and press OK on the remote within 60 seconds.
  The TV refuses while a film is playing and after three requests in ten minutes.
- **With a code:** tap **Use a code instead**. Open any Jellyfin app where you are signed in (Settings → Quick
  Connect) and enter the code shown within five minutes.
- **With a password:** tap **Sign in with password** and type your Jellyfin username and password. The password is
  used once to sign in and is not stored.

**Unlink** removes the link and signs the add-on's device out of Jellyfin. Admins see everyone in Home Assistant on
the Accounts screen and can unlink other people.

## The guest view

People who haven't linked see the guest library, if an admin has set it up: set **Guest Jellyfin user** in the
options, restart the add-on, then on **Accounts** link the guest account with any of the three ways. Guests can browse
and watch trailers on their device; to play on the TV as themselves, they link their own account. Without a guest
user, unlinked people only see the link screen.

## Using the browser

- **Library** (home): Continue watching and Next up for you, recently added per library, and your collections.
- Tap a library for the **media browser**: sort (A–Z, date added, year, rating, runtime), filters (unwatched, 4K,
  HDR, genre, decade) and the A–Z bar on the side. Search finds films, shows, episodes and people.
- A **film or show page** has the cast, the file's video, audio and subtitle streams, chapters, seasons and episodes
  and similar titles, plus **Mark watched**.

## Playing on the TV

**Play on the TV** (or **Resume** / **From start**) starts the film on the TV as your own Jellyfin profile, so your
progress and Next up stay yours. If the TV is off or Jamfin isn't open, the Jamfin integration tries to start it (see
Troubleshooting).

**The busy alert:** if someone else is watching on the TV, Jamfin doesn't take over. The panel shows who is watching
what and how far in ("Ada is watching … on the TV (42:05 in)"; only "something" for a private profile) and
keeps Play disabled. Tap **Got it** if you really want the TV: the next Play takes over.

## Trailers

On a film page, **Trailer** offers:

- **On this phone** (or *On this screen*): plays the trailer stored in Jellyfin right in the panel, streamed through
  the add-on.
- **On the TV**: plays the trailer on the TV as a preview.
- **Watch online**: films with only an online trailer open it in a new tab.

## On the TV and the bias light

**On the TV** is the remote for whatever plays: the artwork and title, the timecode and time left, a scrubber with a
tick per chapter (drag and let go to seek), previous chapter / −10 s / play-pause / +30 s / next chapter, **Skip**
during an intro or credits Jellyfin knows about, lists of chapters, audio tracks and subtitles, and **Stop and go to
Jamfin home**. On a desktop the same controls sit in a rail on the right of every screen.

If the TV has a **bias light** driven by Jamfin, a block shows it: on/off, the mode (**Match the picture**, **Film
colour** or **Warm white**) and the brightness. Jamfin drives the light; the panel only changes its settings.

## Movie night

Movie night is a game for the household, played in the panel: everyone picks films in secret, they face off two at a
time, and the last one standing is tonight's film. The TV does nothing until the end.

- **Host:** open **Movie night** and tap **Open the lobby**. You are the host. Tonight's settings sit on one line
  ("Anything · any rating · any length · 2 picks each"): tap it to change the theme, the maximum age rating, the
  maximum length, **Unwatched only** and the picks per player (1–5).
- **Join:** everyone else opens **Movie night** in their own panel and taps **Join the night** (their Home Assistant
  name, which they can change).
- **Pick:** tap **Pick films** and choose from the films that fit tonight. Nobody sees anyone's picks until the
  reveal. The night starts by itself when everyone has all their picks, or the host taps **Start the night**.
- **Play:** the picks flip over, then the bracket. In each match everyone votes on their own phone and can change
  their vote until the countdown ends. Players who closed the panel for a while count as away and don't hold up the
  vote. A tie goes to a coin flip. The host has **Show now**, **Flip now** and **End**.
- **Champion:** any Home Assistant player can tap **Play on the TV** (the TV switches on and Jamfin plays it as
  usual) or **Open in Jellyfin** (the film in the Jellyfin web app: the server the TV reports, or the **Jellyfin
  server URL** option).
- Each step fires the Home Assistant event `jamfin_addon_movienight` with `phase` (and, for the champion,
  `jellyfin_item_id` and `title`), for automations such as dimming the lights.

### Movie night guests (no Home Assistant account)

The host can make a **one-night guest link** for people without Home Assistant. It works only for that night: it
stops when the night ends, when the host takes it back, or after 6 hours at most, and it shows only the films that
fit tonight's theme and filters (no library, no Home Assistant, no Jellyfin). Guests type a name, pick, vote and see
the champion; they can't play anything on the TV.

Set-up (once):
1. **Guest port.** The add-on listens for guests on port **8098** (Configuration → Network; you can change the host
   port, or clear it to turn guests off). This port is outside Home Assistant's login: it serves only the guest page,
   tonight's posters and the game, never the panel.
2. **Reverse proxy.** On your reverse proxy (for example Nginx Proxy Manager, Caddy or Traefik), give it a public
   https address and forward **only paths under `/j/`** to `<Home Assistant address>:8098`, with websockets on. Add
   the `X-Forwarded-For` and `X-Forwarded-Proto` headers.
3. **`guest_base_url`** (**Movie night guest address**): that public address, for example
   `https://night.example.com` (no path). Links are made from it; empty = no guest links.
4. **`guest_trusted_proxy`** (**Guest proxy address**): the address your reverse proxy connects to the add-on from
   (its address on your network). Only then does the add-on read the guest's own address from
   `X-Forwarded-For` (for the join limits); without it every guest counts as the proxy.
5. Restart the add-on. In the lobby the host now has **Invite a guest**: a QR code and the link with **Copy**.

Links hold a long random secret. Anyone with the link can join until it ends, so share it only with your guests.
Joins are rate-limited, and a guest's browser keeps its seat on reload. A guest the host takes out stays out for the
night. Guests see the same game screens as everyone else, without the host keys, trailers, Play on the TV or Open in
Jellyfin.

## Troubleshooting

- **"The TV is off or Jamfin isn't running" / "Jamfin isn't open on the TV":** turn the TV on and open Jamfin, then
  try again. To have Home Assistant start Jamfin by itself, set the **Launch** entity in the Jamfin integration's
  options (Settings → Devices & services → Jamfin → Configure). The integration then opens Jamfin, waits for it
  and retries once.
- **"Quick Connect is off on the Jellyfin server":** turn it on in the Jellyfin dashboard (General → Quick Connect),
  or link with your username and password.
- **"This TV can't confirm links yet":** the integration is older than 0.5.0 (protocol 1.4). Update it, or link with
  a code or password.
- **No library / can't reach the server:** the add-on uses the server the TV is signed in to (protocol 1.4). If that
  address doesn't work from Home Assistant (or the integration is older), set **Jellyfin server URL** in the options
  and restart the add-on.
- **"No Jamfin TV found in Home Assistant":** set up the Jamfin integration first; the add-on finds its TVs by
  themselves.
- **Logs:** the add-on's **Log** tab. Set **Log level** to `debug`, restart, reproduce the problem and check the log.
  Jellyfin tokens and passwords are never written to the log.

## Privacy

- Jellyfin access tokens stay inside the add-on (`/data`, readable only by the add-on). They are never sent to the
  browser, never written to the log and never put into Home Assistant state.
- Each linked person is a separate device in Jellyfin; unlinking signs it out.
- The add-on only answers Home Assistant's ingress proxy, so it is reachable only through the sidebar panel. It talks
  only to your Home Assistant and your Jellyfin server.
