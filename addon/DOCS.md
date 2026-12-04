# Jamfin

A sidebar panel for **Jamfin**, the Jellyfin client for Android TV. Browse your Jellyfin library from any phone,
tablet or computer signed in to Home Assistant, play things on the TV as your own Jellyfin profile, and use the
panel as a remote.

## Requirements

- The **Jamfin** integration for Home Assistant (jamfin-ha), set up with your TV.
- A Jellyfin server the add-on can reach. With Jamfin protocol 1.4 the add-on takes the server from the TV; before
  that, set **Jellyfin server URL** in the add-on configuration.

## First run

1. Start the add-on and turn on **Show in sidebar** on the add-on's Info tab, then open **Jamfin** from the sidebar.
2. Each Home Assistant user links their own Jellyfin account once. Until then they see the guest view (if a guest
   user is configured) or nothing.

## Options

- **Log level**: how much the add-on writes to its log.
- **Jellyfin server URL**: only needed before Jamfin protocol 1.4.
- **Guest Jellyfin user**: the library shown to users who haven't linked an account yet (optional).

## Privacy

- Jellyfin access tokens stay inside the add-on (`/data`, readable only by the add-on). They are never sent to the
  browser, never written to the log and never put into Home Assistant state.
- The add-on only answers Home Assistant's ingress proxy, so it is reachable only through the sidebar panel.
