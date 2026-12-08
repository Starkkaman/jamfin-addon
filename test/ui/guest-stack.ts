// Guest page stack for the UI smoke (test/ui/guest.test.mjs): the real guest listener with the fake bridge
// (server/test/guest-fake.ts) serving a built web app (JAMFIN_WEB_DIR). Prints one JSON line {link, control} when
// ready. Control (POST http://127.0.0.1:<control>/<op>): match | champion | end | state (GET: the fake's players).
import http from 'node:http';
import { startGuestServer } from '../../server/src/guest/server.js';
import { FakeBridge } from '../../server/test/guest-fake.js';

const port = Number(process.env.GUEST_PORT ?? 19098);
const controlPort = Number(process.env.GUEST_CONTROL_PORT ?? 19097);
const bridge = new FakeBridge();
const svc = await startGuestServer({
  port,
  host: '127.0.0.1',
  baseUrl: `http://127.0.0.1:${port}`,
  webDir: process.env.JAMFIN_WEB_DIR ?? 'web/dist',
  bridgeFor: (id) => (id === 'ui-night' ? bridge : null),
});
const link = svc.createGuestLink('ui-night');

http
  .createServer((req, res) => {
    const op = (req.url ?? '/').slice(1);
    if (op === 'match') bridge.match();
    else if (op === 'champion') bridge.champion();
    else if (op === 'end') svc.revokeGuestLinks('ui-night');
    else if (op !== 'state') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({ players: bridge.players.map((p) => ({ name: p.name, picks: p.picks, vote: p.vote })) }),
    );
  })
  .listen(controlPort, '127.0.0.1', () => console.log(JSON.stringify({ link: link.url, control: `http://127.0.0.1:${controlPort}` })));

process.on('SIGTERM', () => void svc.close().then(() => process.exit(0)));
