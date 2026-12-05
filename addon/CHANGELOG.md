# Changelog

## 0.1.3

- Fixed: audio track, subtitles and chapters did nothing. The add-on didn't find the TV's controls when the TV's media player has a numbered entity id or a `_media_player` unique id (as the Jamfin integration registers it).

## 0.1.2

- The library keeps working while the TV is off or Jamfin is closed: the add-on remembers the last Jellyfin server the TV reported.

## 0.1.1

- Fix: linking through the TV now finishes when you press Link on the TV (the add-on read the result event in the wrong shape; it also checks Quick Connect directly now, so a missed event can't leave it waiting).
- A TV that can't find the chosen profile shows a clear message.

## 0.1.0

First release: a Home Assistant sidebar panel for Jamfin, the Jellyfin client for Android TV.

- **Accounts:** every Home Assistant user links their own Jellyfin account: confirmed on the TV (Jamfin protocol 1.4),
  with a Quick Connect code, or with a username and password. Optional guest library for people who haven't linked.
  Admins can unlink others. Tokens stay in the add-on; each person is their own device in Jellyfin.
- **Library:** home (Continue watching, Next up, recently added, collections), media browser with sort, filters and an
  A–Z bar, search, film / show / season / episode pages, mark watched.
- **Play on the TV** as your own profile, with the busy alert when someone else is watching.
- **Trailers** on this device (streamed through the add-on), on the TV, or online.
- **On the TV:** remote with timecode, chapter scrubber, transport keys, Skip, chapters / audio / subtitles, Stop; the
  bias light when the TV has one; a TV rail on desktop.
- **Movie night:** setup, live phases with host keys, Join from your own panel, Play the champion on the TV.
- Phone, tablet and desktop layouts; day and night themes.
- Images for `amd64` and `aarch64` on GHCR.
