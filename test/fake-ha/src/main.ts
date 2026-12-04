// Standalone fake HA for `npm run dev`. Env: FAKE_HA_PORT (8124), FAKE_HA_TOKEN (dev-token), FAKE_JELLYFIN_URL
// (reported as the TV's Jellyfin server, protocol v1.4), FAKE_HA_TVS (1|2), FAKE_HA_V13=1 (protocol v1.3 only),
// FAKE_HA_BIAS=1 (bias block).
import { DEMO_PROFILES } from './fixture.js';
import { startFakeHa } from './server.js';

const jellyfinUrl = process.env.FAKE_JELLYFIN_URL ?? 'http://127.0.0.1:8096';
const fake = await startFakeHa({
  port: Number(process.env.FAKE_HA_PORT ?? 8124),
  token: process.env.FAKE_HA_TOKEN ?? 'dev-token',
  tvs: Number(process.env.FAKE_HA_TVS ?? 1),
  v14: process.env.FAKE_HA_V13 !== '1',
  bias: process.env.FAKE_HA_BIAS === '1',
  jellyfinUrl,
  // The person on the sofa confirms on the TV: Jamfin authorizes the Quick Connect code as that profile.
  onLinkAccount: async ({ code, profile }) => {
    if (!DEMO_PROFILES.some((p) => p.id === profile)) return 'error';
    const res = await fetch(`${jellyfinUrl}/__fake/quickconnect/authorize?code=${encodeURIComponent(code)}&userId=${profile}`, { method: 'POST' }).catch(() => null);
    return res?.ok && (await res.json()) === true ? 'approved' : 'error';
  },
});
console.log(`fake HA on ${fake.url} (${fake.home.tvs.map((t) => t.name).join(', ')})`);

const stop = () => {
  void fake.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
