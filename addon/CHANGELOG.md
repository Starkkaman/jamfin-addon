# Changelog

## 0.2.2

- Guest posters end in .jpg and are cached for a day, so a proxy's bot protection (like CrowdSec) sees them as images, not page crawling, and phones don't download them again.

## 0.2.1

- Movie night is much faster, and guests' films no longer stop loading. With a big library and several guests on the same Wi-Fi, the guests' posters ran out after a few minutes of browsing (they all counted as one visitor), so the film grid showed only titles. That limit now fits a full room.
- The guest page loads tonight's films 60 at a time as you scroll, instead of the whole library at once, so the films show up in about a second instead of eight on a slow phone connection. Posters in the grid are smaller files, sized for the grid.
- Picking a film or voting shows at once, on the guest page and in the panel. The film grid no longer redraws every poster whenever someone joins or picks.
- The add-on fetches tonight's films from Jellyfin as soon as the lobby opens, so the film browser and the first guest don't wait. When the list is due for a refresh, picks and searches no longer wait either: the add-on answers from the list it has and refreshes it in the background.

## 0.2.0

- Movie night is now a game in the add-on itself. Open Movie night, open the lobby, and everyone joins from their own panel. Each player picks films in secret, the picks flip over, and the films face off two at a time until one is left. Everyone votes on their own phone; a tie goes to a coin flip. The TV stays as it is during the game.
- At the end, "Play on the TV" starts the winning film, and "Open in Jellyfin" opens it in the Jellyfin web app. The add-on tells Home Assistant each step of the night (the `jamfin_addon_movienight` event), so your lights can follow along.
- Friends without Home Assistant can play too, through a one-night guest link: the host taps "Invite a guest" and shares the QR code or the link. It works only for that night (at most 6 hours), shows only tonight's films, and guests can't play anything on the TV. The host can take a guest out, and can take the links back. This needs a public address for the add-on's guest port: see the documentation.
- The lobby starts with your own next step ("Pick films (0 of 2)" or "Your picks are in"), and tonight's settings fit on one line that the host taps to change.

## 0.1.6

- With two or more Jamfin TVs you can pick which one you control: tap "ON <TV>" at the top of the TV panel (on a computer) or of On the TV (on a phone). A small list shows each TV and whether it is off, on or playing. Play, the remote, the "someone is watching" alert and the TV panel then all follow the TV you picked. Your choice is remembered. With one TV nothing changes.
- A show you haven't started now has a "Play S1 · E1" button (the first episode you haven't watched), which plays on the TV like any other play. Shows you have started keep their Resume or Next up button.

## 0.1.5

- Stop asks first when the TV is playing someone else's film, episode or trailer: the Stop button becomes "Stop Ada's film?" with "Stop it" and "Keep playing". It goes back by itself after 6 seconds or when the TV changes. Your own film still stops with one tap.
- On a computer, the TV panel shows your Continue watching list when nothing is playing: tap a film to open its page, or its play button to start it on the TV.

## 0.1.4

- Play waits up to a minute for the TV to switch on and open Jamfin, and the button says "Starting on <TV>…" meanwhile. No more "The TV didn't answer in time" while the film is in fact starting.
- The "someone is watching" alert goes away by itself once they stop, and "Got it" only applies to your next play.
- A film's page shows when the TV is playing it ("Playing on <TV> · 43:47") with a button to open the remote, instead of an out-of-date Resume.
- Error messages look like errors and say what the TV reported; the note about playing without your own profile now shows.
- On the TV: tapping an empty spot no longer changes the bias light; Next chapter is off on the last chapter; all times use one format; the header no longer says PLAYING while the TV is off.
- The TV bar only says Jamfin opens by itself when your Jamfin integration can start it; otherwise it asks you to open Jamfin on the TV.
- The top bar shows the film or library name.
- Easier to read and tap: stronger colours for hints, NOW and the gold buttons in day mode, wider A–Z letters, a fade on the filter row when there are more filters, and SUBTITLES fits in the desktop TV panel.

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
