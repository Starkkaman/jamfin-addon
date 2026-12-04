// Standalone fake Jellyfin for `npm run dev`. Env: FAKE_JELLYFIN_PORT (8096).
import { startFakeJellyfin } from './server.js';

const fake = await startFakeJellyfin({ port: Number(process.env.FAKE_JELLYFIN_PORT ?? 8096) });
console.log(`fake Jellyfin "Demo Library" on ${fake.url} (users: ${fake.library.users.map((u) => u.Name).join(', ')}, guest)`);

const stop = () => {
  void fake.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
