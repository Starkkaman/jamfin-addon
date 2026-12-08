// Jamfin add-on entry point.
// In the add-on: HA via the Supervisor proxy with SUPERVISOR_TOKEN; options from run.sh (JAMFIN_* env).
// For development: JAMFIN_HA_URL / JAMFIN_HA_TOKEN override (e.g. the fake HA), JAMFIN_DEV=1 opens the server.
import { fileURLToPath } from 'node:url';
import { startApp } from './app.js';
import { log } from './log.js';
import { dataDir } from './store.js';

const haUrl = process.env.JAMFIN_HA_URL ?? 'ws://supervisor/core/websocket';
const haToken = process.env.JAMFIN_HA_TOKEN ?? process.env.SUPERVISOR_TOKEN ?? '';
if (!haToken) log.warn('no HA token (SUPERVISOR_TOKEN or JAMFIN_HA_TOKEN); HA will reject the connection');

const app = await startApp({
  port: Number(process.env.JAMFIN_PORT ?? 8099),
  haUrl,
  haToken,
  // server/dist/index.js (or server/src/index.ts in dev) → web/dist
  webDir: process.env.JAMFIN_WEB_DIR ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
  dataDir: dataDir(),
  // Only the Supervisor ingress proxy may connect, unless dev mode is asked for explicitly (JAMFIN_DEV=1, set by
  // tools/dev.mjs). A missing token must never open the server to everyone.
  dev: process.env.JAMFIN_DEV === '1',
  ...(process.env.JAMFIN_DEV_USER ? { devUser: process.env.JAMFIN_DEV_USER } : {}),
  ...(process.env.JAMFIN_JELLYFIN_URL ? { jellyfinUrl: process.env.JAMFIN_JELLYFIN_URL } : {}),
  ...(process.env.JAMFIN_GUEST_USER ? { guestUser: process.env.JAMFIN_GUEST_USER } : {}),
  // Movie night guest links: a second listener outside ingress (JAMFIN_GUEST_PORT, set by run.sh; unset = none).
  ...(process.env.JAMFIN_GUEST_PORT
    ? {
        guest: {
          port: Number(process.env.JAMFIN_GUEST_PORT),
          baseUrl: process.env.JAMFIN_GUEST_BASE_URL ?? '',
          ...(process.env.JAMFIN_GUEST_TRUSTED_PROXY ? { trustedProxy: process.env.JAMFIN_GUEST_TRUSTED_PROXY } : {}),
        },
      }
    : {}),
});

const stop = () => {
  log.info('shutting down');
  void app.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
