// Standalone fake HA for `npm run dev`. Env: FAKE_HA_PORT (8124), FAKE_HA_TOKEN (dev-token), FAKE_JELLYFIN_URL
// (reported as the TV's Jellyfin server, protocol v1.4), FAKE_HA_TVS (1|2), FAKE_HA_V13=1 (protocol v1.3 only),
// FAKE_HA_BIAS=1 (bias block), FAKE_HA_LAUNCH=1 (the integration can start Jamfin), FAKE_HA_CONTROL=1 (POST
// /__fake/control for UI tests). Titles and trailers come from the Demo Library (same ids as the fake Jellyfin).
import { buildDemoLibrary } from '../../fake-jellyfin/src/library.js';
import { startFakeHa } from './server.js';

const library = buildDemoLibrary();

const jellyfinUrl = process.env.FAKE_JELLYFIN_URL ?? 'http://127.0.0.1:8096';
const fake = await startFakeHa({
  port: Number(process.env.FAKE_HA_PORT ?? 8124),
  token: process.env.FAKE_HA_TOKEN ?? 'dev-token',
  tvs: Number(process.env.FAKE_HA_TVS ?? 1),
  v14: process.env.FAKE_HA_V13 !== '1',
  bias: process.env.FAKE_HA_BIAS === '1',
  launch: process.env.FAKE_HA_LAUNCH === '1',
  control: process.env.FAKE_HA_CONTROL === '1',
  jellyfinUrl,
  titleOf: (id) => library.items.get(id)?.Name,
  hasTrailer: (id) => (library.items.get(id)?.localTrailerIds?.length ?? 0) > 0,
  // link_account: the simulated TV approves and authorizes the Quick Connect code in the fake Jellyfin (jellyfinUrl).
});
console.log(`fake HA on ${fake.url} (${fake.home.tvs.map((t) => t.name).join(', ')})`);

const stop = () => {
  void fake.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
