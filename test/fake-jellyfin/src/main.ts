// Standalone fake Jellyfin for `npm run dev`. Env: FAKE_JELLYFIN_PORT (8096); scale runs: FAKE_JELLYFIN_FILMS (extra
// generated films), FAKE_JELLYFIN_REAL_IMAGES=1 (poster-sized images), FAKE_JELLYFIN_IMAGE_MS, FAKE_JELLYFIN_ITEMS_MS
// (per 100 items).
import { startFakeJellyfin } from './server.js';

const num = (k: string) => Number(process.env[k] ?? 0) || 0;
const fake = await startFakeJellyfin({
  port: Number(process.env.FAKE_JELLYFIN_PORT ?? 8096),
  extraFilms: num('FAKE_JELLYFIN_FILMS'),
  realImages: process.env.FAKE_JELLYFIN_REAL_IMAGES === '1',
  imageMs: num('FAKE_JELLYFIN_IMAGE_MS'),
  itemsMsPer100: num('FAKE_JELLYFIN_ITEMS_MS'),
});
console.log(`fake Jellyfin "Demo Library" on ${fake.url} (users: ${fake.library.users.map((u) => u.Name).join(', ')}, guest)`);

const stop = () => {
  void fake.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
